// A real local board, a TSX file like a Paper export and the same component edited
// on the canvas. No accounts, remote assets, bundled fixtures or app test interfaces.
import { expect, test, type Locator, type Page } from './journey'
import fs from 'node:fs'
import path from 'node:path'
import type { TLPageId, TLShapeId } from 'tldraw'
import { canvas_editor, canvas_only, editor_canvas } from './canvas_editor'
import { strip_open } from './top_strip'
import { board_pad, ipad_landscape, type Pad } from './whiteboard_board'

test.use({ trace: 'off' })

// The file the agent places, also used in the design system.
const starter = {
  name: 'Greenhouse.tsx',
  source: `import { useState } from 'react'

export default function Greenhouse() {
  const [plants, setPlants] = useState(1)

  const style = {
    background: 'var(--moss)', color: 'var(--green)',
    border: 0, borderRadius: 'var(--corner-m)',
    padding: '12px 20px', cursor: 'pointer'
  }

  return (
    <main style={{ display: 'grid', height: '100%', placeItems: 'center' }}>
      <button style={style} onClick={() => setPlants(plants + 1)}>
        Plants watered {plants}
      </button>
    </main>
  )
}`,
}

function agent_places({ bound, root }: Pad, phone = false) {
  const { base_sequence } = JSON.parse(fs.readFileSync(bound('scene').scene_path, 'utf8'))
  const file = path.join(root, 'live-edit.json')
  const adds = [{
    id: 'shape:new-live', type: 'geo', x: phone ? 35 : 310, y: phone ? 212 : 200,
    props: { w: phone ? 320 : 560, h: 420, text: starter.name, fill: 'solid' },
    meta: { live: starter },
  }]
  fs.writeFileSync(file, JSON.stringify({ base_sequence, adds }))
  expect(bound('edit', '--file', file).code).toBe('edit_written')
}

const paper = `import React from "react"
export default function Garden() {
  return <section style={{display: "flex", padding: 20}}>
    <label>Plant <input aria-label="Plant" /></label>
  </section>
}`

const components = (page: Page) => page.locator('.surface .live-component' + canvas_only)
const content = (shape: Locator) => shape.locator('.cm-content[contenteditable]')
const control = (shape: Locator, name: string) => shape.getByRole('button', { name, exact: true })
const preview = (shape: Locator) => shape.frameLocator('iframe').frameLocator('iframe')

async function menu(page: Page) {
  await strip_open(page)
  await page.getByRole('button', { name: 'Boards', exact: true }).click()
  const boards = page.getByRole('complementary', { name: 'Boards' })
  await boards.locator('a[aria-current="page"]').click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Rename', exact: true })).toBeVisible()
  return page.getByRole('menuitem', { name: 'Add live component', exact: true })
}

async function edit(page: Page, shape: Locator, source: string) {
  const box = content(shape)
  if (await control(shape, 'Code').isVisible()) await control(shape, 'Code').tap()
  await box.click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.insertText(source)
  await expect(box).toHaveText(source)
}

async function play(shape: Locator) {
  await control(shape, 'Play').tap()
}

async function import_file(page: Page, shape: Locator) {
  if (await control(shape, 'Code').isVisible()) await control(shape, 'Code').tap()
  const [dialog] = await Promise.all([
    page.waitForEvent('filechooser'),
    control(shape, 'Import file').click(),
  ])
  await dialog.setFiles({
    name: 'Garden.tsx', mimeType: 'text/plain', buffer: Buffer.from(paper),
  })
  await expect(content(shape)).toContainText('function Garden()')
  await expect(shape.locator('iframe')).toHaveCount(0)
}

async function scroll_code(page: Page, shape: Locator) {
  const scroller = shape.locator('.cm-scroller')
  const ed = await canvas_editor(page)
  const camera = () => ed.evaluate(editor => editor.getCamera())
  const before = await camera()
  await scroller.hover()
  await page.mouse.wheel(0, 100)
  await expect.poll(() => scroller.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
  expect(await camera()).toEqual(before)
}

async function exercise_editor(page: Page) {
  const shape = components(page)
  await expect(shape.locator('pre')).toContainText('function Greenhouse')
  await expect(shape.locator('iframe')).toHaveCount(0)
  await control(shape, 'Code').tap()
  await expect(content(shape)).toBeVisible()
  await expect(shape.locator('iframe')).toHaveCount(0)
  await expect(page.getByRole('complementary', { name: 'Boards' })).toBeHidden()
  await page.screenshot({ path: test.info().outputPath('editor.png') })
  if (test.info().project.name === 'chromium') await scroll_code(page, shape)
  await play(shape)
  const water = preview(shape).getByRole('button', { name: /Plants watered/ })
  await expect(water).toBeVisible()
  await expect(water).toHaveText('Plants watered 1')
  await water.tap()
  await expect(water).toHaveText('Plants watered 2')
  await expect(shape.locator('iframe')).toHaveAttribute('data-still', 'true')
  await page.screenshot({ path: test.info().outputPath('greenhouse.png') })
  await control(shape, 'Stop').tap()
  await expect(shape.locator('iframe')).toHaveCount(0)

  await expect(shape.locator('img')).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('still.png') })
  await edit(page, shape, 'import "unlisted-package"')
  await play(shape)
  await expect(shape.getByRole('alert')).toContainText('Line 1. Only react can be imported.')
  await expect(shape.locator('iframe')).toHaveCount(0)
  await edit(page, shape, '<strong>It works</strong>')
  await play(shape)
  await expect(preview(shape).getByText('It works')).toBeVisible()
  // An incoming edit invalidates the run, even before the next manual Play.
  const ed = await canvas_editor(page)
  await ed.evaluate(editor => {
    const { id } = editor.getCurrentPageShapes().find(s => s.meta.live)!
    const live = {
      name: 'Update.tsx', data: { plant: 'Tulip' },
      source: 'export default ({data,onEvent}) => <button ' +
        'onClick={()=>onEvent("Pick", data.plant)}>{data.plant}</button>',
    }
    editor.updateShape({ id, type: 'geo', meta: { live } })
  })
  await expect(shape.locator('iframe')).toHaveCount(0)
  await play(shape)
  await preview(shape).getByText('Tulip').tap()
  await expect(shape.getByRole('status')).toHaveText('Pick Tulip')
  await control(shape, 'Stop').tap()
  await import_file(page, shape)
}

async function pair(page: Page) {
  const editor = await canvas_editor(page)
  // Place two copies side by side and keep the same source. Only Play can start them.
  const ids = await editor.evaluate(ed => {
    const first = ed.getCurrentPageShapes().find(shape => shape.meta.live)!
    const second = 'shape:second' as TLShapeId
    const props = { w: 480, h: 400 }
    ed.setCamera({ x: 0, y: 0, z: 1 }, { force: true })
    ed.updateShape({ id: first.id, type: 'geo', x: 92, y: 164, props })
    ed.createShape({ id: second, type: 'geo', x: 612, y: 164, props, meta: first.meta })
    return { first: first.id, second }
  })
  const at = (id: TLShapeId) =>
    page.locator(`.surface .tl-shape[data-shape-id="${id}"] .live-component${canvas_only}`)
  const a = at(ids.first)
  const b = at(ids.second)
  const field = (shape: Locator) => preview(shape).getByRole('textbox', { name: 'Plant' })
  await expect(components(page)).toHaveCount(2)
  await expect(components(page).locator('iframe')).toHaveCount(0)
  await play(a)
  await field(a).tap()
  await page.keyboard.type('Iris')
  await control(a, 'Done').tap()
  await page.keyboard.type('x')
  await expect(field(a)).toHaveValue('Iris')
  await play(b)
  await field(b).tap()
  await page.keyboard.type('Lily')
  await expect(field(b)).toHaveValue('Lily')
  await expect(field(a)).toHaveValue('Iris')
  await page.screenshot({ path: test.info().outputPath('two-previews.png') })

  const frame = a.locator('iframe')
  const width = () => frame.evaluate(el => el.clientWidth)
  const before = await width()
  await editor.evaluate(ed => { ed.setCamera({ x: 60, y: 20, z: 0.8 }, { force: true }) })
  await expect.poll(() => frame.evaluate(el => el.getBoundingClientRect().width))
    .toBeLessThan(before)
  expect(await width()).toBe(before)
  await editor.evaluate((ed, id) => {
    ed.updateShape({ id, type: 'geo', props: { w: 390 } })
  }, ids.first)
  await expect.poll(width).toBeLessThan(before)
  await expect(field(a)).toHaveValue('Iris')
  await expect(field(b)).toHaveValue('Lily')
  await control(a, 'Interact').tap()
  await field(a).tap()
  await field(a).fill('Rose')
  await expect(field(a)).toHaveValue('Rose')
  await expect(field(b)).toHaveValue('Lily')
  return { editor, ids, a, b }
}

async function interruption(page: Page) {
  const { editor, ids, a, b } = await pair(page)
  // Stop, deletion and a new incarnation with the same id must not restart old code.
  await editor.evaluate((ed, id) => {
    const old = ed.getShape(id)!
    ed.deleteShape(id)
    ed.createShape(old)
  }, ids.first)
  await expect(a.locator('iframe')).toHaveCount(0)
  await expect(preview(b).getByRole('textbox')).toHaveValue('Lily')
  const here = await editor.evaluate(ed => {
    const current = ed.getCurrentPageId()
    const away = 'page:away' as TLPageId
    ed.createPage({ id: away, name: 'Elsewhere' })
    ed.setCurrentPage(away)
    return current
  })
  await expect(components(page)).toHaveCount(0)
  await editor.evaluate((ed, id) => { ed.setCurrentPage(id) }, here)
  await expect(components(page)).toHaveCount(2)
  await expect(components(page).locator('iframe')).toHaveCount(0)
  const saved = await editor.evaluate(ed =>
    ed.getCurrentPageShapes().filter(s => s.meta.live).map(s => s.meta.live),
  )
  expect(saved).toHaveLength(2)
  for (const component of saved) {
    expect(component).toMatchObject({ name: 'Garden.tsx', source: paper })
    expect(JSON.stringify(component)).not.toMatch(/Rose|Lily|Iris/)
  }
  return here
}

test('the phone saves quick edits and returns touch to the board', async ({ browser }) => {
  await board_pad(browser, async board => {
    const { ipad } = board
    await ipad.setViewportSize({ width: 390, height: 844 })
    const ed = await canvas_editor(ipad)
    await ed.evaluate(editor => {
      editor.updateInstanceState({ isPenMode: false })
      editor.setCurrentTool('select')
    })
    agent_places(board, true)
    const shape = components(ipad)
    await control(shape, 'Code').tap()
    const box = content(shape)
    await expect(box).toBeVisible()
    await ipad.screenshot({ path: test.info().outputPath('phone-editor.png') })
    await play(shape)
    const water = preview(shape).getByRole('button', { name: /Plants watered/ })
    await water.tap()
    await expect(water).toHaveText('Plants watered 2')
    await control(shape, 'Done').tap()
    await expect(shape.locator('iframe')).toHaveJSProperty('inert', true)
    await ipad.screenshot({ path: test.info().outputPath('phone-live.png') })
    await control(shape, 'Interact').tap()
    await water.tap()
    await expect(water).toHaveText('Plants watered 3')
    await control(shape, 'Code').tap()
    await box.click()
    await ipad.keyboard.press('ControlOrMeta+a')
    const source = '<b>Looking good</b>'
    // CodeMirror inserts the closing tag as the opening tag is typed.
    await ipad.keyboard.type('<b>Looking good')
    await expect(box).toHaveText(source)
    await ipad.keyboard.press('ControlOrMeta+Enter')
    await expect(preview(shape).getByText('Looking good')).toBeVisible()
    await control(shape, 'Done').tap()
    await expect(shape.locator('iframe')).toHaveJSProperty('inert', true)
    const center = await shape.boundingBox()
    const [x, y] = [center!.x + 80, center!.y + 90]
    // Desktop WebKit's touchscreen.tap emits only click here. The board listens
    // for pointerdown/up, so exercise its real mouse pointer in that engine.
    if (test.info().project.name === 'webkit') await ipad.mouse.click(x, y)
    else await ipad.touchscreen.tap(x, y)
    await expect.poll(() => ed.evaluate(editor => editor.getSelectedShapeIds().length)).toBe(1)
  })
})

test('live components share source, run locally and release input', async ({ browser }) => {
  await board_pad(browser, async board => {
    const { ipad, cli } = board
    await ipad.setViewportSize(ipad_landscape)
    const flag = async (on: boolean) => {
      const mode = on ? 'on' : 'off'
      expect(cli('feature-' + mode, '--name', 'components').code).toBe('feature_' + mode)
      await ipad.reload()
      await expect(editor_canvas(ipad)).toBeVisible()
    }
    // Creation is an agent edit. Neither flag state adds an action to the board menu.
    await flag(true)
    await expect(await menu(ipad)).toHaveCount(0)
    await flag(false)
    agent_places(board)
    const off = await canvas_editor(ipad)
    await expect.poll(() => off.evaluate(e => e.getCurrentPageShapes().length)).toBe(1)
    await expect(components(ipad)).toHaveCount(0)
    await flag(true)
    await exercise_editor(ipad)
    const original = await interruption(ipad)
    await flag(false)
    const ed = await canvas_editor(ipad)
    // The restart may open the newest page if the quick round-trip was batched.
    await ed.evaluate((editor, id) => { editor.setCurrentPage(id) }, original)
    await expect.poll(() => ed.evaluate(editor =>
      editor.getCurrentPageShapes().filter(s => s.meta.live).length,
    )).toBe(2)
    await expect(components(ipad)).toHaveCount(0)
    await expect(await menu(ipad)).toHaveCount(0)
  })
})
