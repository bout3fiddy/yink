import { defineConfig } from '@playwright/test'
import { journey_output } from './tests/browser_queue'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { project_match, webkit_journeys } from './src/dev/gate_shards'

delete process.env.TLDRAW_LICENSE_KEY
delete process.env.TLDRAW_LICENSE

process.env.XDG_CONFIG_HOME = path.join(os.tmpdir(), 'tldraw-sync-e2e-no-config')

process.env.AUTO_SEND_PORT ??= '0'

process.env.TLDRAW_SYNC_RELEASES_URL = pathToFileURL(
  path.join(os.tmpdir(), 'tldraw-sync-e2e-no-release'),
).href

export default defineConfig({
  testDir: 'tests',
  outputDir: journey_output(),
  testMatch: '**/*.e2e.ts',
  globalSetup: './tests/browser_queue.ts',
  timeout: 180_000,
  expect: { timeout: 15_000 },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  workers: process.env.CI ? 1 : 2,
  retries: process.env.CI && process.env.BOARD_LATENCY !== '1' ? 1 : 0,
  reporter: process.env.YINK_FIRST_FAILURE
    ? [['list'], ['./src/dev/gate_notice.ts']]
    : [['list']],
  use: { trace: 'retain-on-failure', contextOptions: { reducedMotion: 'reduce' } },
  projects: [
    {
      name: 'chromium',
      testMatch: project_match('chromium', ['**/*.e2e.ts']),

      use: {
        browserName: 'chromium',
        launchOptions: {
          args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
        },
      },
    },

    {
      name: 'webkit',
      use: { browserName: 'webkit' },
      testMatch: project_match('webkit', webkit_journeys),
    },
  ],
})
