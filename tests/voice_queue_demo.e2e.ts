import { expect, test } from './journey'
import { board_pad, chat_open } from './whiteboard_board'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const wav = process.env.VOICE_QUEUE_DEMO ?? ''
const frames_dir = process.env.VOICE_QUEUE_FRAMES ?? path.join(os.tmpdir(), 'voice-queue-frames')
test.skip(wav === '', 'a demo, run by hand')
test.use({
  launchOptions: {
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${wav}%noloop`,
    ],
  },
})

test('the voice queue, recorded', async ({ browser, browserName }) => {
  test.skip(browserName !== 'chromium', 'the spoken file stands in for Chromium only')
  test.setTimeout(120_000)
  await board_pad(browser, async ({ ipad, cli, file, root }) => {
    const args = ['src/cli/main.ts', 'whiteboard-listen', '--binding', file, '--jsonl']
    const agent = spawn(process.env.BUN ?? 'bun', args, {
      env: { ...process.env, BOARD_DATA_DIR: root },
      stdio: 'ignore',
    })
    try {
      expect(cli('feature-on', '--name', 'auto_send')).toMatchObject({ code: 'feature_on' })
      await ipad.reload()
      await expect(ipad.getByTestId('chat-presence')).toHaveAttribute('data-present', 'true')
      await chat_open(ipad)
      await ipad.waitForTimeout(1500)
      await ipad.getByRole('button', { name: 'Record a voice message' }).click()
      const begun = Date.now()
      const frames: number[] = []
      fs.mkdirSync(frames_dir, { recursive: true })
      const gone = ipad.getByText(/Queued on the computer|Sent/)
      let after = Infinity
      while (Date.now() - begun < Math.min(30_000, after)) {
        if (after === Infinity && (await gone.count()) > 0) after = Date.now() - begun + 1500
        const at = Date.now() - begun
        const name = `${String(frames.length).padStart(4, '0')}.png`
        await ipad.screenshot({ path: path.join(frames_dir, name) })
        frames.push(at)
      }
      fs.writeFileSync(path.join(frames_dir, 'times.json'), JSON.stringify(frames))
    } finally {
      agent.kill('SIGTERM')
      await once(agent, 'close')
    }
  })
})
