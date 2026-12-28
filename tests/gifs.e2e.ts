// A GIF in a message: chosen on the iPad it plays above the words and in the thread, and the
// agent is given its frames in order as one picture. Found on Giphy, it goes the same way.
// It is on by default. Switched off, a GIF is a still picture and nothing offers to find one.

import { expect, test, type Page } from './journey'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { png_decode } from '../src/server/png_scale'
import { gif_made } from '../src/shared/gif_fixture'
import { board_pad, chat_open, field, mine, selection_button, send_button } from './whiteboard_board'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

const [red, green, blue] = [1, 2, 3]
const moving = Buffer.from(
  gif_made(120, 80, [red, green, blue].map((fill) => ({ ms: 400, fill }))),
)

// Giphy as the computer meets it, on this one: it has one GIF, or is away.
let giphy_away = false
const giphy_asked: string[] = []
const giphy = http.createServer((request, response) => {
  giphy_asked.push(request.url!)
  response.statusCode = giphy_away ? 500 : 200
  response.end(giphy_away ? '' : moving)
})
test.beforeAll(async () => {
  await new Promise<void>((done) => giphy.listen(0, '127.0.0.1', done))
  process.env.YINK_GIPHY_PORT = String((giphy.address() as AddressInfo).port)
})
test.afterAll(() => {
  delete process.env.YINK_GIPHY_PORT
  giphy.close()
})
test.beforeEach(() => {
  giphy_away = false
  giphy_asked.length = 0
})

async function choose(page: Page) {
  const chooser = page.waitForEvent('filechooser')
  await selection_button(page).click()
  await page.getByRole('menuitem', { name: /Add a picture/ }).click()
  await (await chooser).setFiles({ name: 'wave.gif', mimeType: 'image/gif', buffer: moving })
}

// The colours met across the middle of the picture the agent was given.
function colours_across(png: Uint8Array) {
  const image = png_decode(png)
  if (!image) throw Error('Expected a PNG')
  const met: string[] = []
  const y = Math.round(image.height * 0.7)

  for (let x = 0; x < image.width; x++) {
    const at = 4 * (y * image.width + x)
    const [r, g, b] = [image.rgba[at]!, image.rgba[at + 1]!, image.rgba[at + 2]!]
    const name = r > 230 && g < 30 ? 'red' : g > 230 && r < 30 ? 'green' : b > 230 && r < 30 ? 'blue' : ''
    if (name !== '' && met.at(-1) !== name) met.push(name)
  }

  return met
}

test('a GIF plays in the chat, and its agent is given the frames in order', async ({
  browser,
  browserName,
}) => {
  await board_pad(browser, async ({ ipad, bound, cli, file }) => {
    // Off: a picture like any other, and nothing finds one.
    expect(cli('feature-off', '--name', 'gifs')).toMatchObject({ code: 'feature_off' })
    await ipad.reload()
    await chat_open(ipad)
    await selection_button(ipad).click()
    await expect(ipad.getByRole('menuitem', { name: /Add a picture/ })).toBeVisible()
    await expect(ipad.getByRole('menuitem', { name: /Find a GIF/ })).toHaveCount(0)
    await selection_button(ipad).click()
    await choose(ipad)
    await expect(ipad.getByRole('group', { name: 'Picture, 120 × 80' })).toBeVisible()
    await ipad.getByRole('button', { name: 'Remove picture' }).click()

    expect(cli('feature-on', '--name', 'gifs')).toMatchObject({ code: 'feature_on' })
    await ipad.reload()
    await chat_open(ipad)
    await field(ipad).fill('Move it like this')
    await choose(ipad)
    const row = ipad.getByRole('group', { name: 'GIF, 1.2 s' })
    await expect(row.locator('img')).toHaveAttribute('src', /^blob:/)
    await ipad.screenshot({ path: test.info().outputPath('held.png') })
    await send_button(ipad).click()

    const sent = mine(ipad, 'Move it like this')
    const tile = sent.getByRole('button', { name: 'Open GIF' })
    await expect(tile).toBeVisible()
    // The board's own message takes the place of the one shown at once.
    await expect(sent).toHaveAttribute('data-local', 'false')
    await ipad.screenshot({ path: test.info().outputPath('sent.png') })

    // It is still there, and still a GIF, after a reload. A private WebKit session, as
    // Playwright's is, keeps no file in IndexedDB: there it is opened before one.
    if (browserName !== 'webkit') {
      await ipad.reload()
      await chat_open(ipad)
      await expect(sent).toHaveAttribute('data-local', 'false')
    }
    await tile.click()
    const viewer = ipad.getByRole('dialog', { name: 'Pictures' })
    await expect(viewer.getByRole('listitem')).toHaveText(['0.0', '0.4', '0.8'])
    await expect(viewer.getByRole('img', { name: 'GIF, 1.2 s' })).toBeVisible()
    await ipad.screenshot({ path: test.info().outputPath('opened.png') })
    await ipad.keyboard.press('Escape')
    await expect(viewer).toHaveCount(0)

    await expect.poll(() => bound('poll').events.length).toBe(1)
    const [event] = bound('poll').events
    const out = path.join(path.dirname(file), 'gif.png')
    expect(bound('crop', '--event', event.id, '--out', out)).toMatchObject({ status: 'success' })
    fs.copyFileSync(out, test.info().outputPath('agent.png'))
    expect(colours_across(fs.readFileSync(out))).toEqual(['red', 'green', 'blue'])
  })
})

test('a GIF is found by its words and put in the message with one press', async ({ browser }) => {
  await board_pad(browser, async ({ ipad, bound, file }) => {
    const asked: string[] = []
    let keyed = false
    let broken = true
    await ipad.route(/\/api\/gifs(?:[/?]|$)/, async (route) => {
      const url = new URL(route.request().url())

      // The words of the GIF taken go to the board itself.
      if (url.pathname.endsWith('/words')) return route.continue()
      if (url.pathname.endsWith('/key')) {
        keyed = true
        return route.fulfill({ json: { status: 'success', code: 'key_kept' } })
      }
      if (url.pathname.endsWith('/file')) {
        if (broken && url.searchParams.get('id') === 'gif1') {
          return route.fulfill({ status: 502, json: { code: 'giphy_away', message: 'Away.' } })
        }
        return route.fulfill({ contentType: 'image/gif', body: moving })
      }
      if (!keyed) return route.fulfill({ status: 409, json: { code: 'no_key', message: 'No key.' } })

      const words = url.searchParams.get('q') ?? ''
      asked.push(words)
      const heights = words === 'nothing' ? [] : [120, 200, 160, 120, 200]
      const found = heights.map((height, index) => ({
        id: `gif${index}`, width: 200, height, title: `${words || 'liked'} ${index}`,
        alt: 'Someone waves.',
      }))
      return route.fulfill({ json: { found } })
    })
    await ipad.reload()
    await chat_open(ipad)
    const button = ipad.getByRole('button', { name: 'GIF', exact: true })
    const panel = ipad.getByRole('dialog', { name: 'Find a GIF' })
    await button.click()

    // The first time only, it asks for the key.
    await panel.getByLabel('Giphy key').fill('good0123456789abcdef')
    await ipad.waitForTimeout(400)
    await ipad.screenshot({ path: test.info().outputPath('key.png') })
    await panel.getByRole('button', { name: 'Save' }).click()
    await expect(panel.getByRole('button', { name: 'liked 0' })).toBeVisible()

    // Small, over the message box, with the chat still in sight round it.
    const box = (await panel.boundingBox())!
    expect(box.width).toBeLessThanOrEqual(320)
    expect(box.height).toBeLessThanOrEqual(340)
    expect(box.y + box.height).toBeLessThanOrEqual((await button.boundingBox())!.y)

    // Put away by its button, its cross, Escape, or a press anywhere else.
    const ways = [
      () => button.click(),
      () => panel.getByRole('button', { name: 'Close' }).click(),
      () => ipad.keyboard.press('Escape'),
      () => ipad.mouse.click(box.x + box.width / 2, box.y - 60),
    ]
    for (const put_away of ways) {
      await put_away()
      await expect(panel).toHaveCount(0)
      await button.click()
      await expect(panel.getByRole('button', { name: 'liked 0' })).toBeVisible()
    }

    // Words are asked for once they rest, not at each letter.
    const search = panel.getByRole('searchbox', { name: 'Search GIFs' })
    await search.pressSequentially('nothing', { delay: 30 })
    await expect(panel.getByText('Nothing found')).toBeVisible()
    await search.fill('wave')
    await expect(panel.getByRole('button', { name: 'wave 4' })).toBeVisible()
    expect(asked).toEqual(['', '', '', '', '', 'nothing', 'wave'])
    await ipad.waitForTimeout(400)
    await ipad.screenshot({ path: test.info().outputPath('found.png') })

    // One that Giphy has no file for says so, and the panel stays to choose another.
    await panel.getByRole('button', { name: 'wave 1' }).click()
    await expect(panel.getByText('That one did not come. Try another.')).toBeVisible()
    broken = false
    await panel.getByRole('button', { name: 'wave 2' }).click()
    await expect(panel).toHaveCount(0)
    const held = ipad.getByRole('group', { name: 'GIF', exact: true })
    await expect(held.getByRole('button', { name: 'Remove GIF' })).toHaveCount(1)

    // Put away, it leaves the message as it was.
    await button.click()
    await expect(panel).toBeVisible()
    await ipad.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    await expect(held.getByRole('button', { name: 'Remove GIF' })).toHaveCount(1)

    // Kept with the words not sent yet, it is still a GIF after a reload.
    await ipad.reload()
    await chat_open(ipad)
    await expect(held.locator('img')).toHaveAttribute('src', /id=gif2&look=tile/)

    // Its agent is told in words how it was found, beside the picture of its frames.
    await send_button(ipad).click()
    await expect.poll(() => bound('poll').events.length).toBe(1)
    const [event] = bound('poll').events
    expect(event.gifs).toMatchObject([
      { picture: 1, searched: 'wave', title: 'wave 2', alt: 'Someone waves.' },
    ])
    expect(event).not.toHaveProperty('text')

    // The computer fetched it itself, once, and its agent has the frames in order.
    expect(giphy_asked).toEqual(['/media/gif2/giphy-downsized.gif'])
    const out = path.join(path.dirname(file), 'found.png')
    expect(bound('crop', '--event', event.id, '--out', out)).toMatchObject({ status: 'success' })
    fs.copyFileSync(out, test.info().outputPath('agent.png'))
    expect(colours_across(fs.readFileSync(out))).toEqual(['red', 'green', 'blue'])

    // Opened, it plays whole over the moments its agent was given.
    await ipad.getByRole('button', { name: 'Open GIF' }).click()
    const viewer = ipad.getByRole('dialog', { name: 'Pictures' })
    await expect(viewer.getByRole('listitem')).toHaveText(['0.0', '0.4', '0.8'])
  })
})

type Sent = { crop: { png?: string; held?: string; giphy?: { id: string } } }

test('a GIF goes as words do: ahead of its message, which only names it', async ({ browser }) => {
  await board_pad(browser, async ({ ipad, bound }) => {
    const sent: Sent[] = []
    let hold: Promise<void> | null = null
    let gone = false
    await ipad.route(/\/event\/crop/, async (route) => {
      sent.push(route.request().postDataJSON() as Sent)
      await hold
      if (!gone) return route.continue()

      gone = false
      return route.fulfill({ status: 409, json: { code: 'gif_gone', message: 'Gone.' } })
    })
    await chat_open(ipad)
    await field(ipad).fill('Like this')
    await choose(ipad)
    const remove = ipad.getByRole('button', { name: 'Remove GIF' })
    await expect(remove).toBeVisible()

    // The box is free before the computer has answered, and the message is in the thread.
    const answered = Promise.withResolvers<void>()
    hold = answered.promise
    await send_button(ipad).click()
    await expect(remove).toHaveCount(0)
    await expect(field(ipad)).toHaveText('')
    await expect(mine(ipad, 'Like this').getByRole('button', { name: 'Open GIF' })).toBeVisible()
    await expect.poll(() => sent.length).toBe(1)
    expect(sent[0]!.crop).toEqual({
      session: expect.any(String), held: expect.stringMatching(/^[0-9a-f]{16}$/),
    })
    answered.resolve()
    await expect(mine(ipad, 'Like this')).toHaveAttribute('data-local', 'false')

    // The computer was started again since: the same message takes its picture along.
    hold = null
    gone = true
    await field(ipad).fill('And this')
    await choose(ipad)
    await expect(remove).toBeVisible()
    await send_button(ipad).click()
    await expect(mine(ipad, 'And this')).toHaveAttribute('data-local', 'false')
    expect(sent.map(({ crop }) => crop.png !== undefined)).toEqual([false, false, true])
    await expect.poll(() => bound('poll').events.length).toBe(2)
  })
})

test('a GIF from Giphy still goes when Giphy is away', async ({ browser }) => {
  await board_pad(browser, async ({ ipad, bound }) => {
    await ipad.route(/\/api\/gifs(?:\/file)?\?/, (route) =>
      new URL(route.request().url()).pathname.endsWith('/file')
        ? route.fulfill({ contentType: 'image/gif', body: moving })
        : route.fulfill({ json: { found: [
          { id: 'away1', width: 120, height: 80, title: 'Wave', alt: '' },
        ] } }))
    giphy_away = true
    await chat_open(ipad)
    await ipad.getByRole('button', { name: 'GIF', exact: true }).click()
    await ipad.getByRole('dialog', { name: 'Find a GIF' }).getByRole('button', { name: 'Wave' })
      .click()
    await expect(ipad.getByRole('button', { name: 'Remove GIF' })).toBeVisible()
    await send_button(ipad).click()
    await expect.poll(() => bound('poll').events.length).toBe(1)
    const [event] = bound('poll').events
    expect(event.crop).toMatchObject({ width: 120, height: 80 })
    expect(event.gifs).toMatchObject([{ picture: 1, title: 'Wave' }])
  })
})
