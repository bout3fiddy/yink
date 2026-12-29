import type { Fixtures, PlaywrightWorkerArgs, PlaywrightWorkerOptions } from '@playwright/test'
import { expect, type BrowserContext, type Page } from './journey'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { child_stop } from './board_child'

export type Host = { handshake: string; code: string; boards: { id: string; name: string }[] }
type Word = 'unpair' | 'away' | 'back' | 'newer'
export type Run = {
  host: Host
  context: BrowserContext
  root: string
  tell: (word: Word) => Promise<void>
}

const trusted = { args: ['--ignore-certificate-errors'] }
export const weather = (page: Page) => page.locator('.lines__weather')

type Paired = { dashboard: boolean; run: Run }
type Worker = PlaywrightWorkerArgs & PlaywrightWorkerOptions

export const paired: Fixtures<Paired, object, object, Worker> = {
  dashboard: [false, { option: true }],
  run: async ({ playwright, browserName, dashboard }, use) => {
    const root = mkdtempSync(join(tmpdir(), 'paired-host-'))
    const child = spawn('bun', ['tests/fixtures/paired_open_host.ts', join(root, 'boards')], {
      stdio: ['pipe', 'pipe', 'inherit'],
      env: { ...process.env, BOARD_DASHBOARD: dashboard ? '1' : '0' },
    })
    const said = createInterface({ input: child.stdout! })[Symbol.asyncIterator]()
    const options = browserName === 'chromium' ? trusted : {}
    const browser = await playwright[browserName].launch(options)
    try {
      const host = JSON.parse((await said.next()).value as string) as Host
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 }, hasTouch: true, ignoreHTTPSErrors: true,
      })
      context.setDefaultTimeout(20_000)
      const tell = async (word: string) => {
        child.stdin!.write(word + '\n')
        await said.next()
      }
      await use({ host, context, root: join(root, 'boards'), tell })
    } finally {
      await browser.close()
      await child_stop(child)
      rmSync(root, { recursive: true, force: true })
    }
  },
}

export async function first_visit({ host, context }: Run): Promise<void> {
  const page = await context.newPage()
  await page.goto(`${host.handshake}/?device=${host.code}`)
  await expect(weather(page)).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => caches.match('/kept/page').then((kept) => kept !== undefined)), {
      timeout: 40_000,
    })
    .toBe(true)
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('yink.kept.home') !== null))
    .toBe(true)
  await page.close()
}
