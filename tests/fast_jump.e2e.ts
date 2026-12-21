// Fast jumper (Command-K and touch Jump button), board-level chat page-context toggle,
// and Home quick composer.

import { expect, test, type Page } from './journey'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { child_start, child_stop } from './board_child'
import { shot_checked } from './layout_faults'

const repo_root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const cli_entry = path.join(repo_root, 'src', 'cli', 'main.ts')
const bun = process.env.BUN ?? 'bun'
const ipad = { width: 1180, height: 820 }
const phone = { width: 390, height: 844 }

let data_directory: string
let port = 0
let server: ReturnType<typeof spawn> | null = null

const serve = (at: number) =>
  spawn(bun, [cli_entry, 'serve', '--port', String(at)], {
    cwd: repo_root,
    env: { ...process.env, BOARD_DATA_DIR: data_directory },
    stdio: ['ignore', 'ignore', 'inherit'],
  })

test.beforeEach(async () => {
  data_directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'board-fast-jump-e2e-')))
  ;({ child: server, port } = await child_start(serve, '/api/status'))
})

test.afterEach(async () => {
  try {
    if (server !== null) await child_stop(server)
  } finally {
    fs.rmSync(data_directory, { recursive: true, force: true })
  }
})

async function post(page: Page, pathname: string, data: object): Promise<any> {
  const response = await page.request.post(`http://127.0.0.1:${port}${pathname}`, {
    headers: { 'content-type': 'application/json' },
    data,
  })
  expect(response.ok()).toBe(true)
  return response.json()
}

test('fast jumper, optional page context, and Home quick composer work end to end', async ({
  page,
  browser,
}) => {
  const origin = `http://127.0.0.1:${port}`
  const root = (await post(page, '/api/projects', { name: 'Yink dev', parent: null })).project
    .id as string
  const tech = (await post(page, '/api/projects', { name: 'Tech', parent: root })).project
    .id as string
  const ux = (await post(page, '/api/sessions', { name: 'Board UX/UI Design', project: tech }))
    .session.id as string
  const issues = (await post(page, '/api/sessions', { name: 'Issues', project: tech })).session
    .id as string
  await post(page, '/api/sessions', { name: 'Liquid Software', project: tech })

  await page.setViewportSize(ipad)
  await page.goto(`${origin}/s/${ux}/draw`)
  await expect(page.getByRole('button', { name: 'Jump' })).toBeVisible()

  // Open Chat on iPad and verify optional page context toggle.
  await page.locator('.chat-toggle__button').click()
  await expect(page.getByText(/optional context/)).toBeVisible()
  await page.getByRole('button', { name: 'Ignore' }).click()
  await expect(page.getByText('Page context ignored')).toBeVisible()
  await page.getByRole('button', { name: 'Use page' }).click()
  await expect(page.getByText(/optional context/)).toBeVisible()

  // Open Fast Jumper via Command-K / Control-K from the board.
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
  const dialog = page.getByRole('dialog', { name: 'Jump to a board or chat' })
  await expect(dialog).toBeVisible()

  const input = dialog.getByRole('textbox', { name: 'Jump to a board or chat' })
  await input.fill('iss')
  await expect(dialog.getByRole('button', { name: /Issues/ })).toBeVisible()
  await expect(dialog.getByText('Yink dev / Tech')).toBeVisible()
  await shot_checked(page, 'fast-jump-ipad.png')

  // Pressing Enter jumps directly to Issues and skips Board Home.
  await input.press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect(page).toHaveURL(new RegExp(`/s/${issues}/draw`))
  await expect(page.locator('.board-home')).toHaveCount(0)

  // On a phone at Home, verify Quick Composer picks a board and opens straight into its chat.
  const phone_ctx = await browser.newContext({ viewport: phone, hasTouch: true })
  const mobile = await phone_ctx.newPage()
  await mobile.goto(`${origin}/draw`)
  const composer = mobile.getByRole('form', { name: 'Start a chat from Home' })
  await expect(composer).toBeVisible()
  await composer.getByRole('button', { name: /^In / }).click()
  await composer.getByRole('option', { name: /Issues/ }).click()
  await shot_checked(mobile, 'home-quick-composer-phone.png')

  await composer.getByRole('textbox', { name: 'Start a chat' }).fill('Check retry backoff')
  await composer.getByRole('button', { name: 'Start chat' }).click()
  await expect(mobile).toHaveURL(new RegExp(`/s/${issues}/draw`))
  await expect(mobile.locator('.board-home')).toHaveCount(0)
  await expect(mobile.locator('#board-chat')).toBeVisible()
  await phone_ctx.close()
})
