import { expect, test, type Page } from './journey'
import { board_home_open } from './top_strip'
import fs from 'node:fs'
import path from 'node:path'
import { camera_rested, canvas_editor, canvas_only } from './canvas_editor'
import {
  board_linked,
  board_pad,
  chat_button,
  chat_open,
  chat_send,
  home_line,
  ipad_landscape,
  ipad_narrow,
} from './whiteboard_board'


test.use({ contextOptions: { reducedMotion: 'no-preference' } })
test.use({ trace: 'off' })

const source = (count: number) =>
  Array.from({ length: count }, (_, index) => `export const line_${index + 1} = ${index}`).join(
    '\n',
  )

const place = (page: Page, words: string) =>
  page.getByRole('button', { name: `Show on the canvas: ${words}`, exact: true })
const windowed = (page: Page) => page.locator('.board-block__window' + canvas_only)

async function seen(page: Page, id: string) {
  const editor = await canvas_editor(page)
  return editor.evaluate((editor, id) => {
    const box = editor.getShapePageBounds(id as never)!
    const view = editor.getViewportPageBounds()
    const w = Math.max(0, Math.min(box.maxX, view.maxX) - Math.max(box.minX, view.minX))
    const h = Math.max(0, Math.min(box.maxY, view.maxY) - Math.max(box.minY, view.minY))
    const { x, y, z } = editor.getCamera()
    return { part: (w * h) / (box.w * box.h), camera: [x, y, z].map(Math.round).join(' ') }
  }, id)
}

test('a comment in the chat is pressed to bring the view to its place', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, stage, bound, root, origin, session }) => {
    const long = path.join(root, 'long.ts')
    const few = path.join(root, 'few.ts')
    fs.writeFileSync(long, source(200))
    fs.writeFileSync(few, source(4))
    const block = bound('show', '--file', long)
    expect(block).toMatchObject({ code: 'block_shown', rows: 24, last: 200 })
    const far = bound('show', '--file', few, '--x=9000', '--y=7000')
    expect(far).toMatchObject({ code: 'block_shown', rows: null })
    const shown = {
      root: 'a',
      elements: {
        a: {
          type: 'Drawing',
          props: {
            alt: 'The few lines, drawn', of: far.shape, width: 360, height: 60,
            marks: [{ kind: 'box', x: 2, y: 10, w: 120, h: 40, label: 'few.ts' }],
          },
        },
      },
    }
    const fence = '```'
    const drawn = bound(
      'say',
      '--idempotency-key',
      '00000000-0000-7000-8000-000000000002',
      '--message',
      `Drawn here.\n\n${fence}visual\n${JSON.stringify(shown)}\n${fence}`,
    )
    expect(drawn.code).toBe('message_sent')
    const said = bound(
      'say',
      '--idempotency-key',
      '00000000-0000-7000-8000-000000000001',
      '--message',
      [
        'Three places.',
        '',
        'Comments on shapes:',
        `1. [${block.shape} @120] Line 120 of the long file`,
        `2. [${far.shape}] The few lines`,
        '3. [shape:nowhere] Taken away',
      ].join('\n'),
    )
    expect(said.code).toBe('message_sent')
    const held = await (await fetch(`${origin}/api/drawing.json?session=${session}`)).text()

    for (const page of [stage, ipad]) {
      await expect(page.locator('.board-block' + canvas_only)).toHaveCount(2)
      await chat_open(page)
      await expect(windowed(page)).toHaveAttribute('aria-label', 'long.ts, lines 1–24 of 200')

      const editor = await canvas_editor(page)
      await editor.evaluate((editor) => {
        editor.setCamera({ x: 0, y: 0, z: 1 }, { immediate: true })
      })
      expect((await seen(page, far.shape)).part).toBe(0)
      await place(page, 'The few lines').click()
      const whole = page.locator(".tl-background__wrapper > .place-wash[data-kind='whole']")
      await expect(whole).toHaveCount(1)
      await expect.poll(async () => (await seen(page, far.shape)).part).toBeGreaterThan(0.99)

      await editor.evaluate((editor) => {
        editor.setCamera({ x: 0, y: 0, z: 1 }, { immediate: true })
      })
      await place(page, 'The few lines, drawn').click()
      await expect.poll(async () => (await seen(page, far.shape)).part).toBeGreaterThan(0.99)
      const drawn_shot = page === stage ? 'mac_drawn.png' : 'pad_drawn.png'
      await page.screenshot({ path: test.info().outputPath(drawn_shot) })

      await place(page, 'Line 120 of the long file').click()
      await expect(windowed(page)).toHaveAttribute('aria-label', 'long.ts, lines 118–141 of 200')
      await expect.poll(async () => (await seen(page, block.shape)).part).toBeGreaterThan(0.99)
      await camera_rested(page)

      const band = page.locator(".place-wash[data-kind='line']")
      await expect(band).toHaveCount(1)
      await expect(whole).toHaveCount(0)
      const band_box = (await band.boundingBox())!
      const window_box = (await windowed(page).boundingBox())!
      const row = (band_box.y - window_box.y) / band_box.height
      expect(row).toBeGreaterThan(1.5)
      expect(row).toBeLessThan(3.5)
      expect(band_box.x).toBeGreaterThan(window_box.x)
      expect(band_box.x + band_box.width).toBeLessThan(window_box.x + window_box.width)

      const marker = (await page.getByRole('button', { name: /^Agent comment 1: / }).boundingBox())!
      const card = (await windowed(page).locator('..').boundingBox())!
      expect(marker.x + marker.width).toBeLessThanOrEqual(card.x + 1)
      const shot = page === stage ? 'mac_place.png' : 'pad_line.png'
      await page.screenshot({ path: test.info().outputPath(shot) })
      expect((await seen(page, far.shape)).part).toBe(0)

      await expect(page.locator('.place-wash')).toHaveCount(0)
      await expect(chat_button(page)).toHaveAttribute('aria-expanded', 'true')

      const before = (await seen(page, block.shape)).camera
      await place(page, 'Taken away').click()
      await expect(place(page, 'Taken away')).toContainText('not on the board now')
      expect((await seen(page, block.shape)).camera).toBe(before)
    }

    await expect(stage.getByRole('button', { name: 'Fit drawing' })).toBeVisible()

    await ipad.setViewportSize(ipad_narrow)
    await chat_open(ipad)
    await ipad.getByRole('separator', { name: 'Chat height' }).press('ArrowDown')
    await place(ipad, 'The few lines').click()
    await expect(chat_button(ipad)).toHaveAttribute('aria-expanded', 'true')
    await expect.poll(async () => (await seen(ipad, far.shape)).part).toBeGreaterThan(0.99)
    await ipad.screenshot({ path: test.info().outputPath('pad_place_half.png') })

    const grip = ipad.getByRole('separator', { name: 'Chat height' })
    await grip.press('ArrowUp')
    await expect(grip).toHaveAttribute('aria-valuenow', '100')
    await place(ipad, 'Line 120 of the long file').click()
    await expect(grip).not.toHaveAttribute('aria-valuenow', '100')
    await expect(chat_button(ipad)).toHaveAttribute('aria-expanded', 'true')
    await expect.poll(async () => (await seen(ipad, block.shape)).part).toBeGreaterThan(0.5)
    await ipad.screenshot({ path: test.info().outputPath('pad_place.png') })

    expect(await (await fetch(`${origin}/api/drawing.json?session=${session}`)).text()).toBe(held)

    await ipad.setViewportSize(ipad_landscape)
    const editor = await canvas_editor(ipad)
    const first = await editor.evaluate((editor) => editor.getCurrentPageId())
    await editor.evaluate((editor) => {
      editor.createPage({ name: 'Elsewhere' })
      const other = editor.getPages().find((page) => page.name === 'Elsewhere')!
      editor.setCurrentPage(other.id)
    })
    await chat_open(ipad)
    await place(ipad, 'The few lines').click()
    await expect.poll(() => editor.evaluate((editor) => editor.getCurrentPageId())).toBe(first)
    await expect(place(ipad, 'The few lines')).not.toContainText('not on the board now')
    await expect.poll(async () => (await seen(ipad, far.shape)).part).toBeGreaterThan(0.99)
  })
})

test('a comment in an answer on Home opens its board at the place', async ({ browser }) => {
  await board_linked(browser, async ({ root, ipad, bound, origin }) => {
    const few = path.join(root, 'few.ts')
    fs.writeFileSync(few, source(4))
    const far = bound('show', '--file', few, '--x=9000', '--y=7000')
    expect(far).toMatchObject({ code: 'block_shown' })
    await chat_send(ipad, 'Where are the few lines?')
    const [event] = bound('poll').events
    const told = (...rest: string[]) => bound('ack', '--event', event.id, ...rest).status
    expect(told('--state', 'received')).toBe('success')
    const answer = `Here.\n\nComments on shapes:\n1. [${far.shape}] The few lines`
    expect(told('--state', 'updated', '--message', answer)).toBe('success')

    const editor = await canvas_editor(ipad)
    await editor.evaluate((editor) => {
      editor.setCamera({ x: 0, y: 0, z: 1 }, { immediate: true })
      editor.createPage({ name: 'Elsewhere' })
      editor.setCurrentPage(editor.getPages().find((page) => page.name === 'Elsewhere')!.id)
    })
    await ipad.goto(`${origin}/`)
    await (await home_line(ipad, /^Where are the few lines/)).click()
    await expect(place(ipad, 'The few lines')).toBeVisible()
    await ipad.waitForTimeout(700)
    await ipad.screenshot({ path: test.info().outputPath('pad_sheet.png') })
    await place(ipad, 'The few lines').click()

    await expect(chat_button(ipad)).toHaveAttribute('aria-expanded', 'false')
    await expect.poll(async () => (await seen(ipad, far.shape)).part).toBeGreaterThan(0.99)
    await ipad.screenshot({ path: test.info().outputPath('pad_from_home.png') })
  })
})

test.describe('places on another board', () => {
  test.use({
    except: {
      check: 'lifetime',
      reason: 'The chat stays open as its place is gone to on another board.',
    },
  })

  test('a place pressed in a chat beside another board opens its board there', async ({
    browser,
  }) => {
    await board_pad(browser, async ({ ipad, root, cli, bound, session }) => {
      const few = path.join(root, 'few.ts')
      fs.writeFileSync(few, source(4))
      const far = bound('show', '--file', few, '--x=9000', '--y=7000')
      const other_file = path.join(root, 'other.json')
      const link = ['--protocol', '4', '--owner', 'other', '--out', other_file]
      const linked = cli('whiteboard-link', ...link)
      const other = String(linked.session)
      cli('session-rename', '--session', other, '--name', 'Second')
      const shown = ['--binding', other_file, '--file', few, '--x=5000', '--y=3000']
      const second = cli('whiteboard-show', ...shown)
      expect(second).toMatchObject({ code: 'block_shown' })
      const gone = '0000000000000abc'
      const said = bound(
        'say',
        '--idempotency-key',
        '00000000-0000-7000-8000-000000000003',
        '--message',
        `See [the few lines](${far.shape}), [the second board](board:${other} ${second.shape}), ` +
          `[taken away](shape:nowhere) and [no such board](board:${gone} shape:a).`,
      )
      expect(said.code).toBe('message_sent')
      await chat_open(ipad)

      await place(ipad, 'the second board').click()
      await expect(ipad).toHaveURL(new RegExp(`/s/${other}$`))
      await expect.poll(async () => (await seen(ipad, second.shape)).part).toBeGreaterThan(0.99)
      await expect(chat_button(ipad)).toHaveAttribute('aria-expanded', 'true')
      await expect(place(ipad, 'the few lines')).toBeVisible()

      await place(ipad, 'the second board').click()
      await expect(ipad).toHaveURL(new RegExp(`/s/${other}$`))
      await expect(place(ipad, 'the second board')).not.toContainText('not on the board now')

      await place(ipad, 'no such board').click()
      await expect(ipad.locator('.chat-text__place-gone')).toHaveText(', its board is gone')
      await expect(ipad).toHaveURL(new RegExp(`/s/${other}$`))

      await ipad.setViewportSize({ width: 390, height: 844 })
      const grip = ipad.getByRole('separator', { name: 'Chat height' })
      await grip.press('ArrowUp')
      await expect(grip).toHaveAttribute('aria-valuenow', '100')
      await place(ipad, 'the few lines').click()
      await expect(ipad).toHaveURL(new RegExp(`/s/${session}$`))
      await expect(grip).not.toHaveAttribute('aria-valuenow', '100')
      await expect.poll(async () => (await seen(ipad, far.shape)).part).toBeGreaterThan(0.99)
      await expect(place(ipad, 'the few lines')).not.toContainText('not on the board now')
      await ipad.screenshot({ path: test.info().outputPath('phone_place_across.png') })

      await place(ipad, 'taken away').click()
      await expect(place(ipad, 'taken away')).toHaveAttribute('data-place', 'gone')
    })
  })

  test('Show on canvas and a button an agent made open their board from anywhere', async ({
    browser,
  }) => {
    await board_pad(browser, async ({ ipad, root, cli, bound, session }) => {
      await ipad.setViewportSize(ipad_landscape)
      const few = path.join(root, 'few.ts')
      fs.writeFileSync(few, source(4))
      const other_file = path.join(root, 'other.json')
      const link = ['--protocol', '4', '--owner', 'other', '--out', other_file]
      const other = String(cli('whiteboard-link', ...link).session)
      cli('session-rename', '--session', other, '--name', 'Second')
      const at = ['--binding', other_file, '--file', few, '--x=5000', '--y=3000']
      const second = cli('whiteboard-show', ...at)

      const drawn = async (words: string, answer: (shape: string) => string) => {
        await chat_send(ipad, words)
        const { id } = bound('poll').events.at(-1)
        expect(bound('ack', '--event', id, '--state', 'received').status).toBe('success')
        const { shape } = bound('show', '--file', few, '--x=9000', '--y=7000')
        const told = ['--state', 'updated', '--message', answer(shape)]
        expect(bound('ack', '--event', id, ...told).status).toBe('success')
        return String(shape)
      }
      const show = ipad.getByRole('button', { name: 'Show on canvas', exact: true })
      const made = ipad.getByRole('button', { name: 'See the second board', exact: true })
      const first = await drawn('Draw it.', () => 'Drawn.')
      await expect(show).toHaveCount(1)

      const props = { label: 'See the second board', of: `board:${other} ${second.shape}` }
      const visual = JSON.stringify({ root: 'a', elements: { a: { type: 'Button', props } } })
      await drawn('And there?', () => `There too.\n\n\`\`\`visual\n${visual}\n\`\`\``)
      await expect(made).toBeVisible()
      await expect(show).toHaveCount(1)

      await made.click()
      await expect(ipad).toHaveURL(new RegExp(`/s/${other}$`))
      await expect.poll(async () => (await seen(ipad, second.shape)).part).toBeGreaterThan(0.99)

      await show.click()
      await expect(ipad).toHaveURL(new RegExp(`/s/${session}$`))
      await expect.poll(async () => (await seen(ipad, first)).part).toBeGreaterThan(0.99)
      await expect(chat_button(ipad)).toHaveAttribute('aria-expanded', 'true')

      const home = async () => {
        await board_home_open(ipad)
        await ipad
          .getByRole('link', { name: 'Home' })
          .or(ipad.getByRole('button', { name: 'Home', exact: true }))
          .first()
          .click()
        await expect(ipad.getByRole('main', { name: 'Home' })).toBeVisible()
      }
      await home()
      await show.click()
      await expect(ipad).toHaveURL(new RegExp(`/s/${session}$`))
      await expect.poll(async () => (await seen(ipad, first)).part).toBeGreaterThan(0.99)
      await home()
      await made.click()
      await expect(ipad).toHaveURL(new RegExp(`/s/${other}$`))

      await ipad.setViewportSize({ width: 390, height: 844 })
      const grip = ipad.getByRole('separator', { name: 'Chat height' })
      await grip.press('ArrowUp')
      await expect(grip).toHaveAttribute('aria-valuenow', '100')
      await show.click()
      await expect(ipad).toHaveURL(new RegExp(`/s/${session}$`))
      await expect(grip).not.toHaveAttribute('aria-valuenow', '100')
      await expect.poll(async () => (await seen(ipad, first)).part).toBeGreaterThan(0.99)
      await ipad.screenshot({ path: test.info().outputPath('phone_show.png') })
    })
  })
})

test('words an answer links to shapes are pressed where they are said, and walked', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, bound, root }) => {
    const files = ['one.ts', 'two.ts'].map((name) => path.join(root, name))
    files.forEach((file) => fs.writeFileSync(file, source(3)))
    const one = bound('show', '--file', files[0]!)
    const two = bound('show', '--file', files[1]!, '--x=9000', '--y=7000')
    const said = bound(
      'say',
      '--idempotency-key',
      '00000000-0000-7000-8000-000000000002',
      '--message',
      `Start at [the first file](${one.shape}), then read [the second file](${two.shape}).`,
    )
    expect(said.code).toBe('message_sent')
    await expect(ipad.locator('.board-block' + canvas_only)).toHaveCount(2)
    await chat_open(ipad)

    const first = place(ipad, 'the first file')
    const second = place(ipad, 'the second file')
    await expect(first).toContainText('1')
    await expect(second).toContainText('2')
    await expect(ipad.locator('.chat__comments')).toHaveCount(0)
    await expect(ipad.getByRole('button', { name: /^Agent comment 1: the first file/ })).toHaveCount(1)

    const editor = await canvas_editor(ipad)
    await editor.evaluate((editor) => {
      editor.setCamera({ x: 0, y: 0, z: 1 }, { immediate: true })
    })
    await board_home_open(ipad)
    await first.tap()
    await expect(ipad.locator('.board-home')).toHaveCount(0)
    await expect(first).toHaveAttribute('data-place', 'here')
    await expect(second).toHaveAttribute('data-place', 'waiting')

    const walk = ipad.getByRole('group', { name: 'Places in the answer' })
    await expect(walk).toContainText('the first file')
    await walk.getByRole('button', { name: 'Next place' }).click()
    await expect.poll(async () => (await seen(ipad, two.shape)).part).toBeGreaterThan(0.99)
    await expect(second).toHaveAttribute('data-place', 'here')
    await expect(first).toHaveAttribute('data-place', 'seen')
    await expect(walk.getByRole('button', { name: 'Next place' })).toBeDisabled()
    await ipad.screenshot({ path: test.info().outputPath('pad_walk.png') })
  })
})
