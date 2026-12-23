// A board is a pad of pages. Turning to a new page keeps what was drawn, each device stays on
// its own page, and a request names the page it was sent from so the agent draws there. A page
// may be named, by the person or by the agent that made it, and every screen sees the name. A pen
// finds its pages on the board's home; the Mac keeps its stone with their pictures.

import { expect, test, type Locator, type Page } from './journey'
import fs from 'node:fs'
import path from 'node:path'
import { camera_rested, canvas_editor } from './canvas_editor'
import { finger_hold, pencil_owned } from './finger'
import {
  board_linked,
  board_pad,
  chat_open,
  chat_send,
  draw,
  home_line,
  ipad_landscape,
  sketch_open,
  stroke,
} from './whiteboard_board'
import { shot_checked } from './layout_faults'
import { board_home_open, page_turn, strip_open } from './top_strip'
import { pages_listed } from '../src/client/board_pages'

// Each case owns its disposable board, screens and files. Either worker can take it.
test.describe.configure({ mode: 'parallel' })

// The Mac's pages stone. A pen has none: its pages are on the board's home.
async function pill(page: Page) {
  await strip_open(page)
  return page.getByRole('button', { name: /^Pages/ })
}
const page_in_front = async (page: Page) =>
  (await canvas_editor(page)).evaluate((editor) => editor.getCurrentPageId())

// The page in front by its number and its name, in the words the Mac's stone says them.
async function front(page: Page) {
  const { pages, id } = await (await canvas_editor(page)).evaluate((editor) => ({
    pages: editor.getPages().map(({ id, name, index }) => ({ id, name, index })),
    id: editor.getCurrentPageId() as string,
  }))
  const listed = pages_listed(pages, null)
  const here = listed.find((one) => one.id === id)!
  if (listed.length < 2) return 'Pages'

  return `Pages, page ${here.number} of ${listed.length}${here.name === null ? '' : ', ' + here.name}`
}
const front_is = (page: Page, said: string) => expect.poll(() => front(page)).toBe(said)

// A new page from the board's home, which turns to it and puts the home away.
async function page_add(page: Page) {
  await board_home_open(page)
  await page.locator('.board-home').getByRole('button', { name: 'New page', exact: true }).click()
  await expect(page.locator('.board-home')).toHaveCount(0)
}

// A page row's menu, from the keyboard, as a held row brings it.
async function row_menu(page: Page, row: RegExp) {
  const tree = await board_home_open(page)
  await tree.getByRole('button', { name: row }).focus()
  await page.keyboard.press('Shift+F10')
  return tree.getByRole('menu')
}

test('a page turned on one device stays there, and a request names it', async ({ browser }) => {
  await board_pad(browser, async ({ ipad, cli, bound, origin, session }) => {
    expect(cli('feature-off', '--name', 'follow')).toMatchObject({ code: 'feature_off' })
    await ipad.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await ipad.setViewportSize(ipad_landscape)
    await draw(ipad)
    await front_is(ipad, 'Pages')
    const tree = await board_home_open(ipad)
    await expect(tree.getByRole('button', { name: /^Page 1/ })).toHaveAttribute('aria-current', 'page')
    await ipad.keyboard.press('Escape')
    await page_add(ipad)
    await front_is(ipad, 'Pages, page 2 of 2')
    const second = await page_in_front(ipad)
    expect(second).not.toBe('page:page')

    // The new page is blank, and the first page's ink is kept.
    const shapes = (await canvas_editor(ipad)).evaluate((editor) => [
      editor.getCurrentPageShapeIds().size,
      editor.getPageShapeIds('page:page' as never).size,
    ])
    expect(await shapes).toEqual([0, 1])

    await chat_send(ipad, 'Draw it here.')
    expect(bound('poll').events.at(-1).page).toBe(second)

    // Another device opens on the newest page, and turning there leaves the iPad where it is.
    const phone = await browser.newContext({ viewport: { width: 393, height: 852 }, hasTouch: true })
    await phone.addInitScript(pencil_owned)
    const other = await phone.newPage()
    await other.goto(`${origin}/s/${session}`)
    await front_is(other, 'Pages, page 2 of 2')
    await page_turn(other, /^Page 1/)
    await front_is(other, 'Pages, page 1 of 2')
    await front_is(ipad, 'Pages, page 2 of 2')

    // Each keeps its own page across a reload.
    await other.reload()
    await front_is(other, 'Pages, page 1 of 2')
    await ipad.reload()
    await front_is(ipad, 'Pages, page 2 of 2')
    await phone.close()
  })
})

// A page is deleted from its row's menu on the board's home, held as a board in the list is, and
// the board asks first. The person could not delete a page at all. It goes from every screen; a
// device that had it in front turns to the page before it, not to the first; Undo on the device
// that deleted it brings it back.
test('a page held is deleted, once asked, from every screen, and Undo brings it back', async ({ browser }) => {
  await board_pad(browser, async ({ ipad, origin, session }) => {
    await ipad.setViewportSize(ipad_landscape)
    await draw(ipad)
    for (const n of [2, 3]) {
      await page_add(ipad)
      await front_is(ipad, `Pages, page ${n} of ${n}`)
      await draw(ipad)
    }
    const [first, second, third] = await (await canvas_editor(ipad)).evaluate((editor) =>
      [...editor.getPages()].sort((a, b) => (a.index < b.index ? -1 : 1)).map((page) => page.id),
    )

    // The phone opens on the newest page, the one the iPad has in front and will delete.
    const phone = await browser.newContext({ viewport: { width: 393, height: 852 }, hasTouch: true })
    await phone.addInitScript(pencil_owned)
    const other = await phone.newPage()
    await other.goto(`${origin}/s/${session}`)
    await front_is(other, 'Pages, page 3 of 3')

    // A page held brings its menu; Delete asks, Cancel keeps it, and the home stays open.
    const tree = await board_home_open(ipad)
    const older = tree.getByRole('button', { name: /^Page 2/ })
    await expect(older).toHaveAccessibleDescription('Hold for actions')
    await finger_hold(ipad, older, 600)
    await tree.getByRole('menuitem', { name: 'Delete page' }).click()
    const asked = ipad.getByRole('dialog', { name: 'Delete page 2?' })
    await expect(asked).toBeVisible()
    await asked.getByRole('button', { name: 'Cancel' }).click()
    await expect(asked).toHaveCount(0)
    await expect(tree).toBeVisible()
    await front_is(ipad, 'Pages, page 3 of 3')

    // The page in front, held and deleted: both screens turn to the page before it.
    await finger_hold(ipad, tree.locator('[aria-current="page"]'), 600)
    await tree.getByRole('menuitem', { name: 'Delete page' }).click()
    const deleting = ipad.getByRole('dialog', { name: 'Delete page 3?' })
    await shot_checked(ipad, 'page-delete-asked.png')
    await deleting.getByRole('button', { name: 'Delete page' }).click()
    await expect(deleting).toHaveCount(0)
    await expect(tree.locator('.folders__page')).toHaveCount(2)
    await expect(tree.locator('[aria-current="page"]')).toHaveAccessibleName(/^Page 2/)
    await front_is(ipad, 'Pages, page 2 of 2')
    await front_is(other, 'Pages, page 2 of 2')
    expect(await page_in_front(other)).toBe(second)
    const left = (await canvas_editor(other)).evaluate((editor) => editor.getPages().map((page) => page.id))
    expect((await left).sort()).toEqual([first, second].sort())
    await shot_checked(ipad, 'page-deleted.png')

    // From the keyboard, Shift+F10 brings the menu too; Delete asks with Cancel ready, and
    // Escape is Cancel.
    const menu = await row_menu(ipad, /^Page 1/)
    await menu.getByRole('menuitem', { name: 'Delete page' }).press('Enter')
    const keyed = ipad.getByRole('dialog', { name: 'Delete page 1?' })
    await expect(keyed.getByRole('button', { name: 'Cancel' })).toBeFocused()
    await ipad.keyboard.press('Escape')
    await expect(keyed).toHaveCount(0)
    await expect(tree).toBeVisible()

    // Undo on the iPad brings the third page back, with its drawing, on both screens.
    await ipad.keyboard.press('Escape')
    await expect(ipad.locator('.board-home')).toHaveCount(0)
    await (await canvas_editor(ipad)).evaluate((editor) => void editor.undo())
    await expect.poll(() => front(ipad)).toMatch(/^Pages, page \d of 3$/)
    await front_is(other, 'Pages, page 2 of 3')
    const back = (await canvas_editor(other)).evaluate(
      (editor, id) => editor.getPageShapeIds(id as never).size,
      String(third),
    )
    expect(await back).toBe(1)
    await phone.close()
  })
})

// The last page of a board cannot be deleted: its menu offers only Rename.
test('the only page of a board is not offered to delete', async ({ browser }) => {
  await board_pad(browser, async ({ ipad }) => {
    await ipad.setViewportSize(ipad_landscape)
    await draw(ipad)
    const menu = await row_menu(ipad, /^Page 1/)
    await expect(menu.getByRole('menuitem', { name: 'Rename' })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Delete page' })).toHaveCount(0)
  })
})

// Inside its card's padding, whatever the page's shape: the person's tall page ran out of the
// foot of its card, over the ring that marks the page they are on.
async function picture_inside(page: Page) {
  const shot = page.getByRole('dialog', { name: 'Pages' }).locator('.pages__shot:has(img)')
  await expect(shot).toHaveCount(1)
  const img = shot.locator('img')
  await expect.poll(() => img.evaluate((image: HTMLImageElement) => image.naturalHeight)).toBeGreaterThan(0)
  // Both at one moment: the panel they are in may still be sliding in.
  const { card, picture } = await shot.evaluate((element) => {
    const box = element.getBoundingClientRect()
    const pad = parseFloat(getComputedStyle(element).paddingTop)
    return {
      card: { top: box.top + pad, bottom: box.bottom - pad, left: box.left + pad, right: box.right - pad },
      picture: element.querySelector('img')!.getBoundingClientRect().toJSON(),
    }
  })
  expect(picture.height).toBeGreaterThan(8)
  expect(picture.top).toBeGreaterThanOrEqual(card.top - 0.5)
  expect(picture.bottom).toBeLessThanOrEqual(card.bottom + 0.5)
  expect(picture.left).toBeGreaterThanOrEqual(card.left - 0.5)
  expect(picture.right).toBeLessThanOrEqual(card.right + 0.5)
}

// The Mac's list of pages pictures them; a pen lists them by name on the board's home.
test('a tall page is pictured inside its card, on the Mac wide and narrow', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, stage }) => {
    await ipad.setViewportSize(ipad_landscape)

    // A page far taller than it is wide.
    await stroke(ipad, { x: 400, y: 80 }, { x: 0, y: 220 })
    await stroke(ipad, { x: 440, y: 80 }, { x: 4, y: 220 })

    for (const size of [{ width: 1440, height: 900 }, { width: 720, height: 900 }]) {
      await stage.setViewportSize(size)
      await (await pill(stage)).click()
      await picture_inside(stage)
      await stage.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)))
      await shot_checked(stage, `pages-${size.width}.png`)
      await stage.keyboard.press('Escape')
      await expect(stage.getByRole('dialog', { name: 'Pages' })).toHaveCount(0)
    }
  })
})

// A page is named from its row's menu on the board's home. The name is the board's: the row says
// it, another device lists it, and a request from the page tells the agent.
test('a page is named where it stands, and the agent is told its name', async ({ browser }) => {
  await board_pad(browser, async ({ ipad, bound }) => {
    await ipad.setViewportSize(ipad_landscape)
    await draw(ipad)
    await page_add(ipad)
    const menu = await row_menu(ipad, /^Page 2/)
    await menu.getByRole('menuitem', { name: 'Rename' }).click()
    const tree = ipad.getByRole('navigation', { name: 'Pages' })
    const field = tree.getByRole('textbox', { name: 'Page name' })
    await expect(field).toBeFocused()
    await field.fill('Login   flow ')
    await field.press('Enter')
    await expect(tree.getByRole('button', { name: /^Login flow/ })).toBeFocused()
    await front_is(ipad, 'Pages, page 2 of 2, Login flow')

    // Escape keeps the name it had, and the home stays open.
    await (await row_menu(ipad, /^Login flow/)).getByRole('menuitem', { name: 'Rename' }).click()
    await field.fill('Something else')
    await field.press('Escape')
    await expect(tree).toBeVisible()
    await front_is(ipad, 'Pages, page 2 of 2, Login flow')
    await shot_checked(ipad, 'pages-named.png')

    // Put away mid-word, the name is kept as typed.
    await (await row_menu(ipad, /^Login flow/)).getByRole('menuitem', { name: 'Rename' }).click()
    await field.fill('Sign-in flow')
    await ipad.locator('.board-home__title').click()
    await front_is(ipad, 'Pages, page 2 of 2, Sign-in flow')
    await ipad.keyboard.press('Escape')
    await expect(ipad.locator('.board-home')).toHaveCount(0)

    await chat_send(ipad, 'Draw it here.')
    expect(bound('poll').events.at(-1)).toMatchObject({ page_name: 'Sign-in flow' })

    // On the phone the name leads its row; a name taken away leaves the page its number.
    await ipad.setViewportSize({ width: 393, height: 852 })
    await ipad.getByRole('separator', { name: 'Chat height' }).press('ArrowDown')
    await board_home_open(ipad)
    await expect(tree.getByRole('button', { name: /^Sign-in flow/ })).toBeVisible()
    await shot_checked(ipad, 'pages-named-phone.png')
    await (await row_menu(ipad, /^Sign-in flow/)).getByRole('menuitem', { name: 'Rename' }).click()
    await field.fill('  ')
    await field.press('Enter')
    await front_is(ipad, 'Pages, page 2 of 2')
    const name = (await canvas_editor(ipad)).evaluate((editor) => editor.getCurrentPage().name)
    expect(await name).toBe('Page 2')
  })
})

// Where a name's first letter stands, and its face: of words as drawn, or of the field over them.
const name_place = (name: Locator) =>
  name.evaluate((node) => {
    const style = getComputedStyle(node)
    const box = node.getBoundingClientRect()
    const x = Math.round(box.left + parseFloat(style.paddingLeft))
    const y = Math.round(box.top + box.height / 2)
    return { x, y, size: style.fontSize, weight: style.fontWeight }
  })

// The Mac's field for a page's name once touched the picture over it, hid the page's number and
// moved the name; a new folder's stood a step in from the folders, and a folder's name thinned.
test('a name is typed exactly where it stands', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, stage }) => {
    await ipad.setViewportSize(ipad_landscape)
    await draw(ipad)
    await page_add(ipad)
    await page_turn(stage, /^Page 2/)
    for (const size of [{ width: 1280, height: 800 }, { width: 720, height: 900 }]) {
      await stage.setViewportSize(size)
      await (await pill(stage)).click()
      const pages = stage.getByRole('dialog', { name: 'Pages' })
      const field = pages.getByRole('textbox', { name: 'Name of page 2' })
      await pages.getByRole('button', { name: /^(Name|Rename) / }).click()
      await field.fill('Storyline')
      await field.press('Enter')
      const name = pages.locator('[data-here="true"] :is(.pages__called, .pages__title-text)')
      await expect(name).toHaveText('Storyline')
      await stage.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)))
      const stood = await name_place(name)
      await pages.getByRole('button', { name: 'Rename Storyline' }).click()
      await expect(field).toBeFocused()
      expect(await name_place(field)).toEqual(stood)
      await shot_checked(stage, `name-typed-${size.width}.png`)
      await field.press('Escape')
      await expect(pages.getByRole('button', { name: 'Rename Storyline' })).toBeFocused()
      await stage.keyboard.press('Escape')
      await expect(pages).toHaveCount(0)
    }

    const tree = await board_home_open(ipad)
    const folder = ipad.getByRole('textbox', { name: 'Folder name' })
    await ipad.getByRole('button', { name: 'New folder' }).click()
    const typed = await name_place(folder)
    await shot_checked(ipad, 'name-folder-new.png')
    await folder.fill('Sketches')
    await folder.press('Enter')
    const named = tree.locator('.rail__project-name', { hasText: 'Sketches' })
    const stood = await name_place(named)
    expect(typed.x).toBe(stood.x)
    await named.click({ button: 'right' })
    await ipad.getByRole('menuitem', { name: 'Rename' }).click()
    await expect(folder).toBeFocused()
    expect(await name_place(folder)).toEqual(stood)
    await shot_checked(ipad, 'name-folder.png')
  })
})

// An agent puts its work on a page of its own, named, in one edit, as whiteboard-edit --help
// says. Nobody's screen turns to it; the person finds it among the pages by its name.
test('an agent puts work on a named page of its own, and no screen turns', async ({ browser }) => {
  await board_pad(browser, async ({ ipad, root, cli, file }) => {
    await ipad.setViewportSize(ipad_landscape)
    await draw(ipad)
    const scene_file = path.join(root, 'scene.json')
    const scene_read = () => {
      expect(cli('whiteboard-scene', '--binding', file, '--out', scene_file).code).toBe('scene_read')
      const scene = JSON.parse(fs.readFileSync(scene_file, 'utf8'))
      const ink = scene.records.find((record: { typeName: string }) => record.typeName === 'shape')
      return { scene, ink }
    }
    // An edit of a record that changed since it was read is refused: the stroke is saved whole
    // before the agent reads it.
    await expect.poll(() => scene_read().ink?.props.isComplete).toBe(true)
    const { scene, ink } = scene_read()
    const edit = {
      base_sequence: scene.base_sequence,
      adds: [
        { id: 'page:new-plan', name: 'Agent plan' },
        { id: 'shape:new-note', type: 'text', parentId: 'page:new-plan', x: 0, y: -80,
          props: { text: 'Moved here' } },
      ],
      updates: [{ record: { id: ink.id, type: ink.type, parentId: 'page:new-plan' },
        base_hash: scene.hashes[ink.id] }],
      deletes: [],
    }
    const edit_file = path.join(root, 'page.json')
    fs.writeFileSync(edit_file, JSON.stringify(edit))
    const written = cli('whiteboard-edit', '--binding', file, '--file', edit_file)
    expect(written.code, written.message).toBe('edit_written')

    await front_is(ipad, 'Pages, page 1 of 2')
    const here = (await canvas_editor(ipad)).evaluate((editor) => editor.getCurrentPageShapeIds().size)
    expect(await here).toBe(0)
    await page_turn(ipad, /^Agent plan/)
    await front_is(ipad, 'Pages, page 2 of 2, Agent plan')
    const there = (await canvas_editor(ipad)).evaluate((editor) => editor.getCurrentPageShapeIds().size)
    expect(await there).toBe(2)
  })
})

// The Mac shows the page being drawn on, and its own pages are a press away beside the board's
// name: the person found no way to turn the page on the Mac at all. Both editors can change pages.
test('the Mac turns its own page with follow off and can edit it', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, stage, cli }) => {
    expect(cli('feature-off', '--name', 'follow')).toMatchObject({ code: 'feature_off' })
    await ipad.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await stage.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await ipad.setViewportSize(ipad_landscape)
    await draw(ipad)
    await page_add(ipad)
    await draw(ipad)
    await front_is(stage, 'Pages, page 1 of 2')
    await page_turn(stage, /^Page 2/)
    await expect(await pill(stage)).toHaveAccessibleName('Pages, page 2 of 2')

    await (await pill(stage)).click()
    const pages = stage.getByRole('dialog', { name: 'Pages' })
    await expect(pages.getByRole('button', { name: /^Page 2, Today, you are here/ })).toBeVisible()
    await expect(pages.getByRole('button', { name: 'New page' })).toBeVisible()
    await expect(pages.getByRole('button', { name: 'Name Page 2' })).toBeVisible()
    await expect(pages.locator('.pages__shot img')).toHaveCount(2)
    await stage.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)))
    await shot_checked(stage, 'pages-mac.png')
    await pages.getByRole('button', { name: /^Page 1/ }).click()
    await expect(pages).toHaveCount(0)
    await expect(await pill(stage)).toHaveAccessibleName('Pages, page 1 of 2')
    const shapes = async () =>
      (await canvas_editor(stage)).evaluate((editor) => editor.getCurrentPageShapeIds().size)
    expect(await shapes()).toBe(1)

    // Drawing on the iPad's page leaves the Mac on the page it turned to.
    await stroke(ipad, { x: 420, y: 320 }, { x: 20, y: 15 })
    await expect.poll(async () =>
      (await canvas_editor(stage)).evaluate((editor) => editor.getPageShapeIds(editor.getPages()[1]!.id).size),
    ).toBe(2)
    await expect(await pill(stage)).toHaveAccessibleName('Pages, page 1 of 2')

    await page_turn(stage, /^Page 2/)
    await expect(await pill(stage)).toHaveAccessibleName('Pages, page 2 of 2')
    expect(await shapes()).toBe(2)
  })
})

// A revision in chat can be on a page the person never opened, even one the agent made.
test('Show on canvas turns to the page the answer drew on', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, stage, root, bound, cli }) => {
    expect(cli('feature-off', '--name', 'follow')).toMatchObject({ code: 'feature_off' })
    for (const screen of [ipad, stage]) {
      await screen.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    }
    await ipad.setViewportSize(ipad_landscape)
    await draw(ipad)
    await chat_send(ipad, 'Put the plan on a new page.')
    const { id } = bound('poll').events.at(-1)
    expect(bound('ack', '--event', id, '--state', 'received').status).toBe('success')
    const file = path.join(root, 'plan.json')
    fs.writeFileSync(file, JSON.stringify({
      base_sequence: 1,
      adds: [
        { id: 'page:new-plan', name: 'Plan' },
        { id: 'shape:new-note', type: 'text', parentId: 'page:new-plan',
          x: 9000, y: 7000, props: { text: 'Start here' } },
      ],
    }))
    expect(bound('edit', '--file', file).code).toBe('edit_written')
    expect(bound('ack', '--event', id, '--state', 'updated', '--message', 'Ready.').status)
      .toBe('success')

    await front_is(stage, 'Pages, page 1 of 2')
    for (const [name, screen] of [['ipad', ipad], ['mac', stage], ['phone', ipad]] as const) {
      if (name === 'phone') {
        await screen.setViewportSize({ width: 390, height: 844 })
        await page_turn(screen, /^Page 1/)
      }
      expect(await page_in_front(screen)).toBe('page:page')
      await chat_open(screen)
      if (name === 'ipad') await board_home_open(screen)
      await screen.getByRole('button', { name: 'Show on canvas', exact: true }).click()
      await expect(screen.locator('.board-home')).toHaveCount(0)
      await expect(screen.locator('.board')).toHaveAttribute('data-chat', 'false')
      await front_is(screen, 'Pages, page 2 of 2, Plan')
      await camera_rested(screen)
      await shot_checked(screen, `canvas-${name}.png`)
      await expect(screen.locator('.tl-shape').getByText('Start here', { exact: true }).first())
        .toBeInViewport()
    }
  })
})

// Open in chat on Home turns the board to the page the ask was worked on, not the one this
// device was left on: where the agent drew for it, else where it was asked from.
test('an ask opened in chat from Home turns the board to its page', async ({ browser }) => {
  await board_pad(browser, async ({ root, file, ipad, cli, bound, origin, session }) => {
    await ipad.setViewportSize(ipad_landscape)
    await draw(ipad)
    await page_add(ipad)
    await front_is(ipad, 'Pages, page 2 of 2')
    const second = await page_in_front(ipad)

    const asked = async (words: string) => {
      await chat_send(ipad, words)
      const event = bound('poll').events.at(-1)
      expect(bound('ack', '--event', event.id, '--state', 'received').status).toBe('success')
      return (title: string) => {
        const said = `Title: ${title}\n\nDone.`
        const args = ['--event', event.id, '--state', 'updated', '--message', said]
        expect(bound('ack', ...args).status).toBe('success')
      }
    }
    const left_on_first = async () => {
      await sketch_open(ipad)
      await page_turn(ipad, /^Page 1/)
      await expect.poll(() => page_in_front(ipad)).toBe('page:page')
    }
    const open_from_home = async (title: string) => {
      await ipad.goto(`${origin}/`)
      // Read on the board as it came, an answer waits among those opened; the line opens it.
      await (await home_line(ipad, new RegExp(`^${title}`))).click()
      const sheet = ipad.getByRole('group', { name: title })
      await expect(sheet).toContainText('Done.')
      await sheet.getByRole('button', { name: 'Open in chat' }).click()
      // Open in chat opens the chat beside Home without changing the background view.
      await expect(ipad).toHaveURL(`${origin}/`)
      await expect(ipad.getByRole('complementary', { name: 'Chat' })).toContainText('Done.')
      // Tapping the chat's board link then opens the board on the ask's page.
      await ipad.locator('.chat__origin-link').click()
      await expect(ipad).toHaveURL(`${origin}/s/${session}`)
    }

    // Answered in words: the page it was asked from.
    const words = await asked('Read the tides.')
    await left_on_first()
    words('Tides')
    await open_from_home('Tides')
    await expect.poll(() => page_in_front(ipad)).toBe(second)

    // Drawn on a page the agent made: that page, not the one it was asked from.
    await left_on_first()
    const drawn = await asked('Chart the tides.')
    const scene = cli('whiteboard-scene', '--binding', file)
    const edit = path.join(root, 'chart.json')
    const made = [
      { id: 'page:new-chart', name: 'Chart' },
      {
        id: 'shape:new-card', type: 'geo', parentId: 'page:new-chart', x: 200, y: 200,
        props: { w: 200, h: 80 },
      },
    ]
    fs.writeFileSync(edit, JSON.stringify({ base_sequence: scene.base_sequence, adds: made }))
    expect(cli('whiteboard-edit', '--binding', file, '--file', edit).code).toBe('edit_written')
    drawn('Chart')
    await open_from_home('Chart')
    await expect.poll(() => page_in_front(ipad)).not.toBe('page:page')
    expect(await page_in_front(ipad)).not.toBe(second)
    await sketch_open(ipad)
    await expect(ipad.locator('.tl-shape[data-shape-type="geo"]')).toBeInViewport()
    await shot_checked(ipad, 'opened-on-its-page.png')
  })
})
