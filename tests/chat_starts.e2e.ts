// An agent offers to start another on the board a problem belongs on (`starts`, on by default).
// Off, there is no offer to press. On, one press starts an agent there, at the model offered, and
// hands it the task; the offer then says who took it and what came of it, and leads there. The
// agent started is the stand-in that speaks Claude's stream-json (fake_claude.ts).
//
// Run: bun run build && npx playwright test tests/chat_starts.e2e.ts --project chromium

import { expect, test } from './journey'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { hosts_stop } from './agent_processes'
import {
  action_ms, answers, chat_open, chat_pill, command, field, ipad_landscape, navigation_ms,
  send_button, start_disposable,
} from './whiteboard_board'
import { shot_checked } from './layout_faults'

test.use({ trace: 'off', actionTimeout: action_ms, navigationTimeout: navigation_ms })
const joined_ms = 20_000
const phone = { width: 390, height: 844 }
const title = 'Dashboard opens blank on an iPad'
const task = 'On the iPad and the phone the dashboard shows an empty page. On the desktop it is ' +
  'whole. Find why, fix it, and look at it at both sizes.'

test('an agent offered on another board starts with one press, and says how it goes', async ({
  browser,
}) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'chat-starts-e2e-')))
  const config = path.join(root, 'config', 'tldraw-sync')
  fs.mkdirSync(config, { recursive: true })
  const fake = `${process.env.BUN ?? 'bun'} ${path.resolve('tests/fake_claude.ts')}`
  const agent = ['[Claude]', `start = "${fake}"`, 'permissions = "ask"', `folder = "${root}"`]
  fs.writeFileSync(path.join(config, 'agents.toml'), agent.join('\n') + '\n')
  const config_before = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(root, 'config')
  const context = await browser.newContext({ viewport: ipad_landscape, hasTouch: true })
  const page = await context.newPage()

  try {
    await start_disposable(root)
    const created = command(root, 'session-create', '--name', 'Dashboards')
    const here = String(created.session.id)
    const there = String(command(root, 'session-create', '--name', 'Issues').session.id)
    const origin = new URL(String(created.stage_url)).origin
    await page.goto(`${origin}/s/${here}`)
    await chat_open(page)
    await page.getByRole('button', { name: 'Start Claude' }).click()
    await expect(chat_pill(page)).toHaveAttribute('data-present', 'true', { timeout: joined_ms })

    // The stand-in offers what it is told to.
    const props = { board: there, title, task, agent: 'Claude', model: 'opus', effort: 'high' }
    const spec = { root: 's', elements: { s: { type: 'Start', props } } }
    await field(page).fill(`offer: ${JSON.stringify(spec)}`)
    await send_button(page).click()
    const offer = page.getByRole('group', { name: title })
    const start = offer.getByRole('button', { name: 'Start', exact: true })
    await expect(start).toBeVisible({ timeout: joined_ms })
    await expect(offer.getByText('Issues', { exact: true })).toBeVisible()
    await expect(offer.getByText('Opus, high')).toBeVisible()
    await expect(offer.getByText(task)).toBeVisible()
    await shot_checked(page, 'start-offered-ipad.png')
    await page.setViewportSize(phone)
    await shot_checked(page, 'start-offered-phone.png')

    // Switched off, nothing is offered to press.
    expect(command(root, 'feature-off', '--name', 'starts')).toMatchObject({ code: 'feature_off' })
    await page.reload()
    await chat_open(page)
    await expect(answers(page, 'visual').or(page.locator('.chat-text')).first()).toBeVisible()
    await expect(page.locator('[data-place="start-offer"]')).toHaveCount(0)
    expect(command(root, 'feature-on', '--name', 'starts')).toMatchObject({ code: 'feature_on' })
    await page.reload()
    await chat_open(page)

    await start.click()
    await expect(offer).toHaveAttribute('data-phase', 'done', { timeout: joined_ms })
    await expect(start).toHaveCount(0)
    await expect(offer.getByText(/^Pip/)).toBeVisible()
    await shot_checked(page, 'start-done-phone.png')
    await page.setViewportSize(ipad_landscape)
    await shot_checked(page, 'start-done-ipad.png')

    // It is there after a reload, and leads to the board, where the agent has the task.
    await page.reload()
    await chat_open(page)
    await offer.getByRole('link', { name: 'Open board' }).click()
    await expect(page).toHaveURL(new RegExp(there))
    await chat_open(page)
    await expect(page.getByText(title).first()).toBeVisible({ timeout: navigation_ms })
  } finally {
    await context.close()
    hosts_stop(root)
    command(root, 'stop')
    if (config_before === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = config_before
    fs.rmSync(root, { recursive: true, force: true })
  }
})
