// Fast jumper (Command-K and touch Jump button) and keeping open chat across boards.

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

test('fast jumper and cross-board open chat work end to end', async ({ page }) => {
  const origin = `http://127.0.0.1:${port}`
  const root = (await post(page, '/api/projects', { name: 'Yink dev', parent: null })).project
    .id as string
  const tech = (await post(page, '/api/projects', { name: 'Tech', parent: root })).project
    .id as string
  const ux = (await post(page, '/api/sessions', { name: 'Board UX/UI Design', project: tech }))
    .session.id as string
  const issues = (await post(page, '/api/sessions', { name: 'Issues', project: tech })).session
    .id as string
  const liquid = (await post(page, '/api/sessions', { name: 'Liquid Software', project: tech }))
    .session.id as string
  const board_ids = new Map([
    ['Board UX/UI Design', ux],
    ['Issues', issues],
    ['Liquid Software', liquid],
  ])

  await page.setViewportSize(ipad)
  await page.goto(`${origin}/s/${ux}`)
  await expect(page.getByRole('button', { name: 'Jump' })).toBeVisible()

  // Open Chat on Board UX/UI Design (no extra page-context/Ignore clutter).
  await page.locator('.chat-toggle__button').click()
  await expect(page.locator('#board-chat')).toBeVisible()
  await expect(page.getByText(/optional context/)).toHaveCount(0)

  // Open Fast Jumper via Command-K / Control-K from the board.
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
  const dialog = page.getByRole('dialog', { name: 'Jump to a board or chat' })
  await expect(dialog).toBeVisible()

  const input = dialog.getByRole('textbox', { name: 'Jump to a board or chat' })
  await input.fill('iss')
  await expect(dialog.getByRole('button', { name: /Issues/ })).toBeVisible()
  await expect(dialog.getByText('Yink dev / Tech')).toBeVisible()
  await shot_checked(page, 'fast-jump-ipad.png')

  // Pressing Enter jumps directly to Issues, skips Board Home, and keeps Board UX/UI Design's
  // open chat on the side with its board origin link, and the global Chats dropdown switches to
  // Issues in one tap.
  await input.press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect(page).toHaveURL(new RegExp(`/s/${issues}`))
  await expect(page.locator('.board-home')).toHaveCount(0)
  await expect(page.locator('#board-chat')).toBeVisible()
  await expect(page.locator('.chat__origin-link')).toContainText('Board UX/UI Design')
  await page.locator('[aria-controls="chat-rooms"]').click()
  await page.locator('.chat__rooms').getByRole('button', { name: /Issues/ }).click()
  await expect(page.locator('.chat__origin-link')).toHaveCount(0)
})
