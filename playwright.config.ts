// Browser journeys against the real board, with the pinned Playwright and host-installed
// Chromium and WebKit (`bun run test:browser` builds first). Each spec starts and restarts its own board on
// a temporary data directory, so there is no shared web server here. The diagram journey saves
// its screenshots with the test results, for review of the rendered layout.
//
// Specs are named `*.e2e.ts` so that `bun test`, which also collects `*.spec.ts`, never runs
// them.

import { defineConfig } from '@playwright/test'
import { journey_output } from './tests/browser_queue'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { project_match, webkit_journeys } from './src/dev/gate_shards'

// This Mac's own licence key never enters a test board: a test board carries ours, as a new
// install's does.
delete process.env.TLDRAW_LICENSE_KEY
delete process.env.TLDRAW_LICENSE

// Nor does this Mac's own setup: a test board offers to start only the agents its test sets up.
process.env.XDG_CONFIG_HOME = path.join(os.tmpdir(), 'tldraw-sync-e2e-no-config')

// Nor are this Mac's models asked when a voice has asked for something: its quiet alone is read.
process.env.AUTO_SEND_PORT ??= '0'

// Nor does it ask GitHub for the latest release. The first page of each board waited for that
// answer with one of its two background reads, so a journey could fail on a slow reply from
// there. No release is told here; the journeys about updating name one of their own.
process.env.TLDRAW_SYNC_RELEASES_URL = pathToFileURL(
  path.join(os.tmpdir(), 'tldraw-sync-e2e-no-release'),
).href

export default defineConfig({
  testDir: 'tests',
  outputDir: journey_output(),
  testMatch: '**/*.e2e.ts',
  // One run at a time on a shared computer: see tests/browser_queue.ts.
  globalSetup: './tests/browser_queue.ts',
  timeout: 180_000,
  expect: { timeout: 15_000 },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  workers: process.env.CI ? 1 : 2,
  // On GitHub a failed journey gets one more try. One that needs it is listed in the job
  // summary (src/dev/gate_notice.ts). Speed is never measured twice to get a better number.
  retries: process.env.CI && process.env.BOARD_LATENCY !== '1' ? 1 : 0,
  reporter: process.env.YINK_FIRST_FAILURE
    ? [['list'], ['./src/dev/gate_notice.ts']]
    : [['list']],
  use: { trace: 'retain-on-failure', contextOptions: { reducedMotion: 'reduce' } },
  projects: [
    {
      name: 'chromium',
      testMatch: project_match('chromium', ['**/*.e2e.ts']),

      // A make-believe microphone, granted without a prompt, for the voice journey.
      use: {
        browserName: 'chromium',
        launchOptions: {
          args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
        },
      },
    },

    // The iPad runs WebKit, whose canvas encoder, picker and clipboard are its own. The
    // journeys that never need Chromium's pen input also run there.
    {
      name: 'webkit',
      use: { browserName: 'webkit' },
      testMatch: project_match('webkit', webkit_journeys),
    },
  ],
})
