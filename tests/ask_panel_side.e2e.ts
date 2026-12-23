// Side-by-side Ask panel and Chat drawer on desktop:
// 1. Both composers share the same bottom baseline and 12px side inset.
// 2. Dragging the Chat drawer's edge moves the Ask panel live instead of hiding it behind the chat.
// 3. Home lies behind both at its full width: neither coming, nor drawn wider, wraps a line anew.
// 4. The Ask panel's own left edge resizes it and saves the preferred width.

import { expect, test } from './journey'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  board_pad,
  chat_open,
  chat_send,
  navigation_ms,
  panel_arrived,
} from './whiteboard_board'

test.use({
  trace: 'off',
  except: {
    check: 'lifetime',
    reason: 'A pinned chat stays open across Home navigation.',
  },
})

function listener(root: string, binding: string) {
  const args = ['src/cli/main.ts', 'whiteboard-listen', '--binding', binding, '--jsonl']
  const child = spawn(process.env.BUN ?? 'bun', args, {
    env: { ...process.env, BOARD_DATA_DIR: root },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const closed = once(child, 'close')
  return async () => {
    child.kill('SIGTERM')
    await closed
  }
}

test('Ask panel aligns with Chat drawer and glides as it resizes, over a Home that stays', async ({
  browser,
}) => {
  await board_pad(browser, async ({ root, file, ipad: page, bound, cli, session }) => {
    await page.setViewportSize({ width: 1600, height: 900 })
    expect(cli('feature-on', '--name', 'ask_reply')).toMatchObject({ code: 'feature_on' })

    await chat_open(page)
    await chat_send(page, 'Check the side-by-side layout.')
    const [event] = bound('poll').events
    expect(bound('ack', '--event', event.id, '--state', 'received').status).toBe('success')
    expect(
      bound('ack', '--event', event.id, '--state', 'working', '--message', 'Checking layout').status,
    ).toBe('success')

    const leave = listener(root, file)
    try {
      await expect
        .poll(() => cli('whiteboard-members', '--session', session).listening?.length ?? 0, {
          timeout: navigation_ms,
        })
        .toBe(1)

      // Navigate to Home via the docked rail while keeping the Chat drawer open (pinned).
      await page.getByRole('link', { name: 'Home' }).click()
      const home = page.getByRole('main', { name: 'Home' })
      await expect(home).toBeVisible({ timeout: navigation_ms })
      const drawer = page.locator('#board-chat')
      await expect(drawer).toBeVisible()

      // Home reaches on under the chat: it is as wide as the board's place, chat or no chat.
      const width = async () => (await home.boundingBox())!.width
      const whole = await page.locator('.shell__board').evaluate((place) => place.clientWidth)
      expect(await width()).toBe(whole)

      // Open the Ask panel beside the Chat drawer.
      const card = home.getByRole('region', { name: 'At work' }).getByRole('button', {
        name: /^Agent/,
      })
      await expect(card).toContainText('Checking layout', { timeout: navigation_ms })
      await card.click()

      const askPanel = page.locator('.ask-sheet .bottom-sheet')
      await expect(askPanel).toBeVisible({ timeout: navigation_ms })
      await panel_arrived(askPanel)

      const askComposer = askPanel.locator('.chat__composer')
      const chatComposer = drawer.locator('.chat__composer')
      await expect(askComposer).toBeVisible({ timeout: navigation_ms })
      await expect(chatComposer).toBeVisible()

      // 1. Both composers share the same bottom baseline and 12px side inset.
      const [askBox, drawerBox, askCompBox, chatCompBox] = await Promise.all([
        askPanel.boundingBox(),
        drawer.boundingBox(),
        askComposer.boundingBox(),
        chatComposer.boundingBox(),
      ])
      expect(askBox).not.toBeNull()
      expect(drawerBox).not.toBeNull()
      expect(askCompBox).not.toBeNull()
      expect(chatCompBox).not.toBeNull()

      const askCompBottom = askCompBox!.y + askCompBox!.height
      const chatCompBottom = chatCompBox!.y + chatCompBox!.height
      expect(Math.abs(askCompBottom - chatCompBottom)).toBeLessThanOrEqual(1)
      expect(Math.abs(askCompBox!.x - askBox!.x - 12)).toBeLessThanOrEqual(1)
      expect(
        Math.abs(askBox!.x + askBox!.width - (askCompBox!.x + askCompBox!.width) - 12),
      ).toBeLessThanOrEqual(1)

      expect(await width()).toBe(whole)
      await page.screenshot({ path: test.info().outputPath('side-by-side.png') })

      // 2. Resizing the Chat drawer moves the Ask panel live (never hides it behind the drawer).
      const chatEdge = drawer.locator('.chat-edge')
      const chatEdgeBox = await chatEdge.boundingBox()
      expect(chatEdgeBox).not.toBeNull()
      const startX = chatEdgeBox!.x + chatEdgeBox!.width / 2
      const startY = chatEdgeBox!.y + chatEdgeBox!.height / 2

      await page.mouse.move(startX, startY)
      await page.mouse.down()
      await page.mouse.move(startX - 80, startY, { steps: 6 })

      await expect(page.locator('.board')).toHaveAttribute('data-resizing', 'true')
      const midAsk = await askPanel.boundingBox()
      const midDrawer = await drawer.boundingBox()
      expect(midAsk).not.toBeNull()
      expect(midDrawer).not.toBeNull()
      expect(midDrawer!.width).toBeGreaterThan(drawerBox!.width + 50)
      // Ask panel stays flush to the left of the Chat drawer during the drag.
      expect(Math.abs(midAsk!.x + midAsk!.width - midDrawer!.x)).toBeLessThanOrEqual(2)
      expect(await width()).toBe(whole)

      await page.mouse.up()
      await expect(page.locator('.board')).not.toHaveAttribute('data-resizing', 'true')

      // 4. The Ask panel's own left edge resizes it and persists the width.
      const askBefore = (await askPanel.boundingBox())!
      const askEdge = askPanel.locator('.chat-edge')
      await expect(askEdge).toBeVisible()
      const askEdgeBox = (await askEdge.boundingBox())!
      const ax = askEdgeBox.x + askEdgeBox.width / 2
      const ay = askEdgeBox.y + askEdgeBox.height / 2

      await page.mouse.move(ax, ay)
      await page.mouse.down()
      await page.mouse.move(ax - 60, ay, { steps: 6 })
      await page.mouse.up()

      const askAfter = (await askPanel.boundingBox())!
      expect(askAfter.width).toBeGreaterThan(askBefore.width + 40)
      expect(await width()).toBe(whole)
      const saved = await page.evaluate(() => window.localStorage.getItem('tldraw-sync.ask-width'))
      expect(Number(saved)).toBe(Math.round(askAfter.width))

      // 5. The list of boards folds away beside Home, Home takes its room, and it stays folded
      // through Settings and a reload; the button at the page's top left brings it back.
      await askPanel.getByRole('button', { name: 'Close', exact: true }).click()
      await expect(askPanel).toHaveCount(0)
      const boards = page.getByRole('complementary', { name: 'Boards' })
      const opener = page.getByRole('button', { name: /^Boards/ })
      await expect(opener).toHaveCount(0)
      await boards.getByRole('button', { name: 'Close the list of boards' }).click()
      await expect(boards).toHaveCount(0)
      const home_box = async () => (await home.boundingBox())!
      await expect.poll(home_box).toMatchObject({ x: 0, width: 1600 })
      await expect(opener).toBeFocused()
      await page.screenshot({ path: test.info().outputPath('boards-folded.png') })
      await home.getByRole('button', { name: 'Settings' }).click()
      const settings = page.getByRole('main', { name: 'Settings' })
      await expect(settings).toBeVisible()
      await expect(opener).toBeVisible()
      await settings.getByRole('button', { name: 'Home' }).click()
      await page.reload()
      await expect(home).toBeVisible({ timeout: navigation_ms })
      await expect(boards).toHaveCount(0)
      await opener.click()
      await expect(boards).toBeVisible()
      await expect(opener).toHaveCount(0)
      await expect.poll(width).toBe(whole)
      expect(await boards.evaluate((list) => list.contains(document.activeElement))).toBe(true)
    } finally {
      await leave()
    }
  })
})
