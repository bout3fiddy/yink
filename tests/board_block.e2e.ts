import { expect, test, type Page } from './journey'
import fs from 'node:fs'
import path from 'node:path'
import { canvas_editor, canvas_only } from './canvas_editor'
import { board_linked } from './whiteboard_board'

test.use({ trace: 'off' })

const fixture = [
  "import { marks } from './marks'",
  '',
  '// Count the marks on a board, by who made them.',
  'export function tally(names: string[]) {',
  '  const seen = new Map<string, number>()',
  '',
  '  for (const name of names) seen.set(name, (seen.get(name) ?? 0) + 1)',
  '',
  '\treturn seen.size > 0 ? `${seen.size} people` : null   ',
  '}',
  '',
  'export const nobody = tally([])',
].join('\n')

type Held = { id: string; type: string; meta: unknown; props: { richText: unknown } }

async function held(origin: string, session: string): Promise<Held[]> {
  return (await fetch(`${origin}/api/drawing.json?session=${session}`)).json()
}

const block = (page: Page) => page.locator('.tl-shape[data-shape-type="text"] .board-block')

async function misplaced(page: Page): Promise<number> {
  const editor = await canvas_editor(page)
  return editor.evaluate((editor) => {
    const shape = editor.getCurrentPageShapes().find((s) => 'block' in s.meta)!
    const bounds = editor.getShapePageBounds(shape)!
    const corner = editor.pageToViewport(bounds.point)
    const frame = editor.getContainer().getBoundingClientRect()
    const zoom = editor.getZoomLevel()
    const paint = document.querySelector('.board-block__paint')!
    const box = paint.getBoundingClientRect()
    const edges = (element: Element) => {
      const range = document.createRange()
      range.selectNodeContents(element)
      const { left, top, right, bottom } = range.getBoundingClientRect()
      return [left, top, right, bottom]
    }
    const painted = [...paint.querySelectorAll(':scope > p')]
    const stock = [...document.querySelectorAll('.board-block__stock .tl-rich-text > p')]
    let worst = painted.length === stock.length && painted.length > 0 ? 0 : Infinity

    for (const [index, line] of painted.entries()) {
      if (line.textContent === '') continue

      const theirs = edges(stock[index]!)

      for (const [side, value] of edges(line).entries()) {
        worst = Math.max(worst, Math.abs(value - theirs[side]!))
      }
    }

    return Math.max(
      worst,
      Math.abs(box.left - (frame.left + corner.x)),
      Math.abs(box.top - (frame.top + corner.y)),
      Math.abs(box.width - Math.ceil(bounds.w / shape.props.scale) * shape.props.scale * zoom),
      Math.abs(box.height - Math.ceil(bounds.h / shape.props.scale) * shape.props.scale * zoom),
    )
  })
}

const colour = (page: Page, selector: string) =>
  page.locator(selector).first().evaluate((element) => getComputedStyle(element).color)

test('an agent shows a range of a file as a coloured block of real text', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, stage, bound, root, session, origin }) => {
    const secret = path.join(root, '.env.local')
    fs.writeFileSync(secret, 'TOKEN=never-shown\n')
    const refused = bound('show', '--file', secret)
    expect(refused).toMatchObject({ status: 'failure', code: 'usage_error' })
    expect(refused.message).toContain('named as a secret')
    expect(await held(origin, session)).toEqual([])

    const scene = JSON.parse(fs.readFileSync(bound('scene').scene_path, 'utf8'))
    const words = {
      id: 'shape:new-words',
      typeName: 'shape',
      type: 'text',
      parentId: 'page:page',
      index: 'a1',
      x: 0,
      y: 0,
      rotation: 0,
      isLocked: false,
      opacity: 1,
      meta: {},
      props: {
        text: 'Plain words',
        size: 'm',
        font: 'draw',
        color: 'black',
        textAlign: 'start',
        autoSize: true,
        scale: 1,
        w: 160,
      },
    }
    const edit = path.join(root, 'words.json')
    const adds = [words]
    fs.writeFileSync(
      edit,
      JSON.stringify({ base_sequence: scene.base_sequence, adds, updates: [], deletes: [] }),
    )
    expect(bound('edit', '--file', edit).code).toBe('edit_written')

    const file = path.join(root, 'tally.ts')
    fs.writeFileSync(file, fixture)
    const shown = bound('show', '--file', file, '--lines', '3-10')
    expect(shown).toMatchObject({
      status: 'success',
      code: 'block_shown',
      label: 'tally.ts',
      language: 'ts',
      first: 3,
      last: 10,
    })
    expect(shown.x).toBeGreaterThan(0)
    expect(shown.y).toBeGreaterThan(0)

    for (const page of [ipad, stage]) {
      const editor = await canvas_editor(page)
      await editor.evaluate((editor) => {
        editor.zoomToFit({ animation: { duration: 0 } })
        editor.resetZoom()
      })
      await expect(block(page)).toHaveCount(1)
      await expect(block(page).locator('.board-block__title')).toHaveText('tally.ts, lines 3–10')
      await expect(block(page).locator('.board-block__title')).toBeVisible()
      await expect(block(page).locator('.board-block__numbers')).toHaveText(
        /^3\n4\n5\n6\n7\n8\n9\n10$/,
      )
      await expect(block(page).locator('.board-block__numbers')).toBeVisible()
      await expect(block(page).locator('.board-block__paint > p')).toHaveCount(8)
      await expect(block(page).locator('.board-block__paint > p').nth(1)).toHaveText(
        'export function tally(names: string[]) {',
      )
      await expect(block(page).locator('.board-block__paint > p').nth(6)).toHaveText(
        '  return seen.size > 0 ? `${seen.size} people` : null',
      )

      const plain = await colour(page, '.board-block__paint')
      const keyword = await colour(page, '.board-block__paint .chat-code__keyword')
      const comment = await colour(page, '.board-block__paint .chat-code__comment')
      expect(new Set([plain, keyword, comment]).size).toBe(3)
      expect(await colour(page, '.board-block__stock .tl-rich-text')).toBe('rgba(0, 0, 0, 0)')

      await page.evaluate(() => document.fonts.ready)
      await expect.poll(() => misplaced(page)).toBeLessThan(0.75)

      const texts = page.locator('.tl-shape[data-shape-type="text"]')
      await expect(texts).toHaveCount(2)
      const untouched = texts.filter({ hasText: 'Plain words' })
      await expect(untouched.locator('.board-block, .board-block__stock')).toHaveCount(0)
      expect(await colour(page, '.tl-shape[data-shape-type="text"] .tl-rich-text')).not.toBe(
        'rgba(0, 0, 0, 0)',
      )
    }

    await ipad.screenshot({ path: test.info().outputPath('pad.png') })
    await stage.screenshot({ path: test.info().outputPath('stage.png') })

    const pad = await canvas_editor(ipad)
    await pad.evaluate((editor, id) => {
      editor.setCurrentTool('select')
      editor.setEditingShape(id as Parameters<typeof editor.setEditingShape>[0])
    }, shown.shape as string)
    await expect(ipad.locator('.board-block__paint' + canvas_only)).toHaveCount(0)
    await expect(ipad.locator('.board-block__title' + canvas_only)).toBeVisible()
    await pad.evaluate((editor) => {
      editor.setEditingShape(null)
      editor.setCurrentTool('draw')
    })
    await expect(ipad.locator('.board-block__paint' + canvas_only)).toHaveCount(1)

    const shapes = await held(origin, session)
    expect(shapes.map((shape) => shape.type)).toEqual(['text', 'text'])
    const kept = shapes.find((shape) => shape.id === shown.shape)!
    expect(kept.meta).toEqual({ block: { language: 'ts', label: 'tally.ts', first: 3 } })
    const stored = JSON.stringify(kept.props.richText)
    expect(stored).not.toContain('"marks"')
    expect(stored).not.toContain('never-shown')
    const paragraphs = (kept.props.richText as { content: { type: string }[] }).content
    expect(paragraphs.map((paragraph) => paragraph.type)).toEqual(Array(8).fill('paragraph'))

    expect(bound('show', '--file', secret).code).toBe('usage_error')
    expect((await held(origin, session)).length).toBe(2)

    const png = await fetch(`${origin}/api/drawing.png?session=${session}`)
    expect(png.status).toBe(200)
    fs.writeFileSync(test.info().outputPath('drawing.png'), Buffer.from(await png.arrayBuffer()))
  })
})
