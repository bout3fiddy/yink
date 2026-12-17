// What is said or drawn goes by itself, with nothing pressed and nothing new on the screen. The
// models are away in these boards, so every rest is a patient one. Switched off, Send is pressed.

import type { Page } from '@playwright/test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { hold_ms } from '../src/client/press_hold'
import { finger_hold } from './finger'
import { expect, test } from './journey'
import { microphone_fake, microphone_wake, say } from './microphone_fake'
import { board_pad, chat_open, pen_take, stroke } from './whiteboard_board'

test.use({ permissions: ['microphone'] })

const drawn = '"selection"'

async function said(ipad: Page) {
  await say(ipad, true)
  await ipad.waitForTimeout(900)
  await say(ipad, false)
}

test('what is drawn or said goes by itself, and the listening goes on', async ({ browser }) => {
  await board_pad(browser, async ({ ipad, cli, file, root }) => {
    const sent: string[] = []
    ipad.on('request', (request) => {
      const body = request.method() === 'POST' ? (request.postData() ?? '') : ''
      if (!body.includes('"sketch_notify"')) return

      const kinds = ['Talked while sketching', '"voice"', '"selection"']
      sent.push(kinds.find((kind) => body.includes(kind)) ?? 'other')
    })

    // Nothing goes of itself on a board with no agent, so one listens.
    const args = ['src/cli/main.ts', 'whiteboard-listen', '--binding', file, '--jsonl']
    const agent = spawn(process.env.BUN ?? 'bun', args, {
      env: { ...process.env, BOARD_DATA_DIR: root },
      stdio: 'ignore',
    })
    const gone = once(agent, 'close')
    try {
      const present = () =>
        expect(ipad.getByTestId('chat-presence')).toHaveAttribute('data-present', 'true')
      await present()

      // Off: drawn and left, nothing goes. The pen is in hand.
      await stroke(ipad, { x: 280, y: 290 }, { x: 20, y: 15 })
      await ipad.waitForTimeout(4500)
      expect(sent).toEqual([])

      expect(cli('feature-on', '--name', 'auto_send')).toMatchObject({ code: 'feature_on' })
      await ipad.reload()
      await present()
      await microphone_fake(ipad)
      const rail = ipad.getByRole('navigation', { name: 'Drawing tools' })
      await pen_take(ipad)

      // Only drawn.
      await stroke(ipad, { x: 300, y: 400 }, { x: 30, y: 15 })
      await expect.poll(() => sent).toEqual([drawn])

      // The pen held: it goes, the chat stays put away, and the pen listens still.
      await finger_hold(ipad, rail.getByRole('button', { name: 'Pen', exact: true }), hold_ms + 160)
      await microphone_wake(ipad)
      await expect(rail.locator('.strip__talk')).toHaveAccessibleName('Talking')
      await said(ipad)
      await expect.poll(() => sent).toEqual([drawn, 'Talked while sketching'])
      await expect(rail.locator('.strip__talk')).toHaveAccessibleName('Talking')
      await expect(ipad.getByRole('button', { name: 'Send', exact: true })).toBeHidden()
      await rail.getByRole('button', { name: 'Stop talking' }).click()

      // The chat's microphone, pressed once for two messages.
      await chat_open(ipad)
      await ipad.getByRole('button', { name: 'Record a voice message' }).click()
      const row = ipad.getByRole('group', { name: 'Recording', exact: true })
      for (const count of [3, 4]) {
        await expect(row).toBeVisible()
        await said(ipad)
        await expect.poll(() => sent.length).toBe(count)
      }
      expect(sent.slice(2)).toEqual(['"voice"', '"voice"'])
      await expect(row).toBeVisible()

      // Nothing more said, nothing more goes.
      await ipad.waitForTimeout(5000)
      expect(sent).toHaveLength(4)
    } finally {
      agent.kill('SIGTERM')
      await gone
    }
  })
})
